import { AsyncLocalStorage } from "node:async_hooks";
import {
  aliasLength,
  aliasStart,
  environmentMask,
  linkContext,
  OutboundPrivacyError,
  type PrivacyOptions,
} from "./environment.js";

export { OutboundPrivacyError } from "./environment.js";

import type { RuntimeConfig } from "@helm/shared";
import { nextSSEFrameBoundary } from "../protocol/streaming.js";

export type OutboundPrivacyMode = RuntimeConfig["outbound_privacy"];
const opaque = new Set([
  "previous_response_id",
  "cachedContent",
  "encrypted_content",
  "signature",
  "thoughtSignature",
  "redacted_thinking",
  "input_audio",
  "inlineData",
  "fileData",
  "file_id",
  "file_data",
  "image_url",
  "image",
  "audio",
  "video",
]);
const identifiers = new Set([
  "model",
  "name",
  "type",
  "id",
  "user_id",
  "account_uuid",
  "device_id",
  "session_id",
  "tool_use_id",
  "prompt_cache_key",
  "previous_response_id",
  "call_id",
  "tool_call_id",
  "url",
  "image_url",
  "file_uri",
  "mime_type",
  "role",
]);
const schemas = new Set(["parameters", "input_schema", "response_format", "json_schema"]);

export function createOutboundPrivacy(mode: OutboundPrivacyMode, options: PrivacyOptions = {}) {
  const {
    mask: replace,
    restore: restoreText,
    values,
    put,
    categories,
    cleanSignedText,
  } = environmentMask(options, mode === "block");
  function maskNode(value: unknown, key = "", schema = false): unknown {
    if (opaque.has(key) && value !== null && value !== undefined && value !== "")
      throw new OutboundPrivacyError();
    if (typeof value === "string") {
      const masked =
        value && /^(password|passwd|api[_-]?key|access[_-]?token|hostname|username)$/i.test(key)
          ? put(
              value,
              /^hostname$/i.test(key)
                ? "hostname"
                : /^username$/i.test(key)
                  ? "username"
                  : "secret",
            )
          : replace(value);
      if (masked !== value && (schema || identifiers.has(key))) throw new OutboundPrivacyError();
      return masked;
    }
    if (Array.isArray(value)) return value.map((item) => maskNode(item, key, schema));
    if (!value || typeof value !== "object") return value;
    const record = value as Record<string, unknown>;
    const type = record.type;
    if (
      type === "thinking" &&
      typeof record.signature === "string" &&
      record.signature &&
      typeof record.thinking === "string"
    ) {
      // Anthropic verifies this text. Never change it or let a decorated block
      // smuggle other fields past the ordinary checks.
      if (
        !cleanSignedText(record.thinking) ||
        Object.keys(record).some((k) => !["type", "thinking", "signature"].includes(k))
      )
        throw new OutboundPrivacyError();
      return value;
    }
    if (
      typeof type === "string" &&
      [
        "redacted_thinking",
        "document",
        "image",
        "image_url",
        "input_image",
        "input_file",
        "input_audio",
        "image_generation",
        "file_search",
      ].includes(type)
    )
      throw new OutboundPrivacyError();
    return Object.fromEntries(
      Object.entries(value).map(([name, child]) => {
        if (replace(name) !== name) throw new OutboundPrivacyError();
        return [name, maskNode(child, name, schema || schemas.has(name))];
      }),
    );
  }
  function restoreNode(value: unknown, key = ""): unknown {
    if (opaque.has(key) || identifiers.has(key)) return value;
    if (typeof value === "string") return restoreText(value);
    if (Array.isArray(value)) return value.map((item) => restoreNode(item, key));
    if (!value || typeof value !== "object") return value;
    if (
      ["signature", "thoughtSignature", "encrypted_content"].some((name) =>
        Boolean((value as Record<string, unknown>)[name]),
      )
    )
      return value;
    return Object.fromEntries(
      Object.entries(value).map(([name, child]) => [name, restoreNode(child, name)]),
    );
  }
  return {
    mask<T>(value: T): T {
      return mode === "off" ? value : (maskNode(value) as T);
    },
    count: () => values.size,
    categories,
    restore<T>(value: T): T {
      return mode === "off" ? value : (restoreNode(value) as T);
    },
    async *restoreStream(source: AsyncIterable<string>): AsyncIterable<string> {
      if (mode !== "mask" || values.size === 0) {
        yield* source;
        return;
      }
      let buffer = "";
      // Keep a short ambiguous prefix ("z", "zq", "zqh") in its original
      // frame until more text arrives. A completed word like "quiz" at a
      // block boundary must be emitted, not mistaken for a truncated alias.
      const tails = new Map<string, { text: string; literal: boolean }>();
      const pending: Array<() => string> = [];
      let pendingBytes = 0;
      function finish(prefix = "") {
        for (const [key, tail] of tails) {
          if (!key.startsWith(prefix)) continue;
          if (tail.text.length >= aliasStart.length) throw new OutboundPrivacyError();
          tail.literal = true;
          tails.delete(key);
        }
      }
      const before = new Map<string, string>();
      function fragment(text: string, channel: string) {
        const joined = (tails.get(channel)?.text ?? "") + text;
        tails.delete(channel);
        // A known placeholder can be split at any byte of its ASCII spelling.
        // Hold only its unfinished suffix, independently for each semantic lane.
        let held = 0;
        for (let n = 1; n <= Math.min(joined.length, aliasLength - 1); n++) {
          const suffix = joined.slice(-n);
          if (aliasStart.startsWith(suffix) || /^zqhp[0-9a-f]{0,24}$/.test(suffix)) held = n;
        }

        const visible = held ? joined.slice(0, -held) : joined;
        const prev = before.get(channel) ?? "";
        if (!before.has(channel) && before.size >= 1024) throw new OutboundPrivacyError();
        before.set(channel, linkContext(prev, visible));
        const restored = restoreText(visible, prev);
        if (!held) return restored;
        if (tails.size >= 256) throw new OutboundPrivacyError();
        const tail = { text: joined.slice(-held), literal: false };
        tails.set(channel, tail);
        return { toJSON: () => restored + (tail.literal ? tail.text : "") };
      }
      function transform(value: unknown, channel: string, path = "", key = ""): unknown {
        if (opaque.has(key) || identifiers.has(key)) return value;
        if (typeof value === "string") {
          const delta =
            key === "content" ||
            key === "text" ||
            key === "partial_json" ||
            key === "arguments" ||
            key === "delta";
          return delta ? fragment(value, `${channel}:${path}`) : restoreText(value);
        }
        if (Array.isArray(value))
          return value.map((child, index) => {
            const id =
              child && typeof child === "object" && "index" in child
                ? String(child.index)
                : String(index);
            return transform(child, channel, `${path}[${id}]`, key);
          });
        if (!value || typeof value !== "object") return value;
        return Object.fromEntries(
          Object.entries(value).map(([name, child]) => [
            name,
            transform(child, channel, `${path}.${name}`, name),
          ]),
        );
      }
      function frame(wire: string): () => string {
        const lines = wire.split(/\r\n|\r|\n/);
        const data = lines
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trimStart())
          .join("\n");
        if (!data || data === "[DONE]") {
          if (data === "[DONE]") finish();
          return () => wire;
        }
        let event: unknown;
        try {
          event = JSON.parse(data);
        } catch {
          throw new OutboundPrivacyError();
        }
        if (!event || typeof event !== "object" || Array.isArray(event))
          throw new OutboundPrivacyError();
        const record = event as Record<string, unknown>;
        const kind = typeof record.type === "string" ? record.type : "chat";
        if (
          JSON.stringify(event).includes('"thinking_delta"') ||
          JSON.stringify(event).includes('"signature_delta"')
        )
          return () => wire;
        if (kind === "content_block_stop") finish(`content_block_delta:${record.index ?? ""}:`);
        const isDelta = kind === "chat" || kind.endsWith("delta");
        const channel = `${kind}:${record.item_id ?? record.index ?? ""}:${record.output_index ?? ""}:${record.content_index ?? ""}`;
        const result = isDelta ? transform(event, channel) : restoreNode(event);
        if (
          ["message_stop", "response.completed", "response.failed", "response.incomplete"].includes(
            kind,
          ) &&
          tails.size
        )
          finish();
        return () =>
          [
            ...lines.filter((line) => !line.startsWith("data:")),
            `data: ${JSON.stringify(result)}`,
          ].join("\n");
      }
      for await (const chunk of source) {
        buffer += chunk;
        if (buffer.length > 1024 * 1024) throw new OutboundPrivacyError();
        for (;;) {
          const boundary = nextSSEFrameBoundary(buffer);
          if (!boundary) break;
          const render = frame(buffer.slice(0, boundary.index));
          const end = buffer.slice(boundary.index, boundary.index + boundary.length);
          pending.push(() => render() + end);
          pendingBytes += boundary.index + boundary.length;
          if (pendingBytes > 1024 * 1024 || pending.length > 2048) throw new OutboundPrivacyError();
          if (!tails.size) {
            for (const emit of pending) yield emit();
            pending.length = 0;
            pendingBytes = 0;
          }
          buffer = buffer.slice(boundary.index + boundary.length);
        }
      }
      if (buffer.trim()) pending.push(frame(buffer));
      finish();
      for (const emit of pending) yield emit();
    },
  };
}

export const outboundPrivacyContext = new AsyncLocalStorage<
  ReturnType<typeof createOutboundPrivacy>
>();
