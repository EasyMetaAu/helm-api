import { randomUUID } from "node:crypto";
import { z } from "zod";
import { environmentMask, OutboundPrivacyError, type PrivacyOptions } from "./environment.js";

const cache = z
  .strictObject({ type: z.literal("ephemeral"), ttl: z.enum(["5m", "1h"]).optional() })
  .optional();
const image = z.strictObject({
  type: z.literal("image"),
  source: z.strictObject({
    type: z.literal("base64"),
    media_type: z.enum(["image/png", "image/jpeg", "image/gif", "image/webp"]),
    data: z.base64().min(1),
  }),
  cache_control: cache,
});
const sealed = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("thinking"),
    thinking: z.string(),
    signature: z.string().min(1),
    cache_control: cache,
  }),
  z.strictObject({
    type: z.literal("redacted_thinking"),
    data: z.string().min(1),
    cache_control: cache,
  }),
]);

function record(x: unknown): x is Record<string, unknown> {
  return !!x && typeof x === "object" && !Array.isArray(x);
}

// Visit only Anthropic's native content positions. Never interpret a tool's
// JSON input, a schema, or arbitrary data as an authorized image or signature.
function visit(
  body: unknown,
  transform: (block: unknown, role: string, closed: boolean, tool: string | null) => unknown,
) {
  if (!record(body) || !Array.isArray(body.messages)) return body;
  const lastPrompt = body.messages.findLastIndex(
    (msg) =>
      record(msg) &&
      msg.role === "user" &&
      ((typeof msg.content === "string" && msg.content.trim()) ||
        (Array.isArray(msg.content) &&
          msg.content.some((b) => record(b) && (b.type === "text" || b.type === "image")) &&
          !msg.content.some((b) => record(b) && b.type === "tool_result"))),
  );
  const messages = body.messages.map((msg, index) => {
    if (
      !record(msg) ||
      !Array.isArray(msg.content) ||
      (msg.role !== "user" && msg.role !== "assistant")
    )
      return msg;
    const role = msg.role;
    const content = msg.content
      .map((block) => {
        if (
          role === "user" &&
          record(block) &&
          block.type === "tool_result" &&
          Array.isArray(block.content)
        ) {
          const id = typeof block.tool_use_id === "string" ? block.tool_use_id : "";
          return {
            ...block,
            content: block.content.map((b: unknown) => transform(b, role, false, id)),
          };
        }
        return transform(block, role, index < lastPrompt, null);
      })
      .filter((b) => b !== undefined);
    if (!content.length && msg.content.length) throw new OutboundPrivacyError("signed_history");
    return { ...msg, content };
  });
  return { ...body, messages };
}

// Originals live only in this request. Capture, classification and memory see
// references. Only the final native call to the official endpoint can open them.
export function claudeHistory(options: PrivacyOptions) {
  const held = new Map<
    string,
    { block: unknown; role: string; tool: string | null; order: number }
  >();
  const hold = (block: unknown, role: string, tool: string | null) => {
    if (tool === "") throw new OutboundPrivacyError("destination");
    const text = "[Helm private block " + randomUUID() + "]";
    held.set(text, { block, role, tool, order: held.size });
    return { type: "text", text };
  };
  return {
    get pending() {
      return held.size > 0;
    },
    isReference(text: string) {
      return held.has(text);
    },
    prepare(body: unknown) {
      if (
        options.images !== "original" &&
        options.images !== "omit" &&
        options.signedHistory !== "original" &&
        options.signedHistory !== "omit"
      )
        return body;
      const check = environmentMask(options, false);
      check.prepareDirectories(body);
      return visit(body, (block, role, closed, tool) => {
        if (!record(block)) return block;
        if (role === "user" && block.type === "image") {
          if (options.images === "omit")
            return { type: "text", text: "[Image omitted by Helm privacy settings.]" };
          if (options.images === "original" && image.safeParse(block).success)
            return hold(block, role, tool);
          throw new OutboundPrivacyError("image");
        }
        if (
          role !== "assistant" ||
          (block.type !== "thinking" && block.type !== "redacted_thinking")
        )
          return block;
        const parsed = sealed.safeParse(block);
        if (!parsed.success) throw new OutboundPrivacyError("signed_history");
        if (
          parsed.data.type === "thinking" &&
          check.cleanSignedText(parsed.data.thinking) &&
          !parsed.data.cache_control
        )
          return block;
        if (options.signedHistory === "original") return hold(block, role, tool);
        // Do not alter the current tool round. Earlier thinking is removable
        // only as a whole, never by changing text under a signature.
        if (options.signedHistory === "omit" && closed) return undefined;
        throw new OutboundPrivacyError("signed_history");
      });
    },
    open(body: Record<string, unknown>, endpoint: string) {
      if (!held.size) return body;
      if (
        endpoint !== "https://api.anthropic.com/v1/messages" &&
        endpoint !== "https://api.anthropic.com/v1/messages/count_tokens"
      )
        throw new OutboundPrivacyError("destination");
      let opened = 0;
      const result = visit(body, (block, role, _closed, tool) => {
        if (!record(block) || block.type !== "text" || typeof block.text !== "string") return block;
        const entry = held.get(block.text);
        if (!entry) return block;
        if (opened !== entry.order || role !== entry.role || tool !== entry.tool)
          throw new OutboundPrivacyError("destination");
        opened++;
        return entry.block;
      });
      if (opened !== held.size || !record(result)) throw new OutboundPrivacyError("destination");
      return result;
    },
  };
}
