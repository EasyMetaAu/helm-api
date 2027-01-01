import { createHmac, randomBytes } from "node:crypto";
import {
  createOutboundPrivacy,
  OutboundPrivacyError,
  type OutboundPrivacyMode,
  outboundPrivacyContext,
  type PrivacyOptions,
} from "@helm/core";
import type { MiddlewareHandler } from "hono";
import type { AppEnv } from "../app.js";
import { RequestAdmissionError } from "../runtime/memory-admission.js";

const textPath =
  /^(?:\/(?:v1\/)?(?:chat\/completions|messages(?:\/count_tokens)?|responses(?:\/input_tokens)?)|\/openai\/v1\/responses|\/engines\/[^/]+\/chat\/completions|\/openai\/deployments\/[^/]+\/chat\/completions|\/(?:v1beta\/)?models\/[^/]+:(?:generateContent|streamGenerateContent|countTokens))$/;
const unsupportedPath =
  /^\/(?:v1\/(?:images|audio|videos|tts|3d|realtime|live)|(?:v1\/|openai\/v1\/)?responses|v1beta\/interactions|admin\/api\/(?:oauth\/[^/]+\/test|api-key-pools\/[^/]+\/accounts\/[^/]+\/test|requests\/[^/]+\/replay))(?:\/|$)/;
const inferenceNamespace =
  /^\/(?:v1(?:\/|$)|v1beta(?:\/|$)|models\/|responses(?:\/|$)|messages(?:\/|$)|chat\/|engines\/|openai\/(?:v1\/|deployments\/))/;
const maxBody = 1024 * 1024;

async function boundedBody(
  body: ReadableStream<Uint8Array> | null,
  signal?: AbortSignal,
): Promise<string> {
  if (!body) return "";
  const reader = body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder();
  let text = "",
    bytes = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const chunk = await reader.read();
      signal?.throwIfAborted();
      if (chunk.done) return text + decoder.decode();
      bytes += chunk.value.byteLength;
      if (bytes > maxBody) throw new OutboundPrivacyError("request_size");
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function* decodedBody(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): AsyncIterable<string> {
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      yield decoder.decode(chunk.value, { stream: true });
    }
    const tail = decoder.decode();
    if (tail) yield tail;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// This scope only separates aliases. Authentication and account selection
// remain in their normal handlers. Missing caller identity gets a one-shot key.
function aliasScope(headers: Headers, body: unknown, serverKey: Buffer): string | undefined {
  const credential = headers.get("x-api-key") || headers.get("authorization");
  if (!credential || !body || typeof body !== "object") return;
  const meta = (body as Record<string, unknown>).metadata;
  const raw =
    meta && typeof meta === "object" ? (meta as Record<string, unknown>).user_id : undefined;
  let id: unknown;
  if (typeof raw === "string") {
    try {
      id = JSON.parse(raw);
    } catch {
      /* Application-defined opaque ID. */
    }
  }
  const fields = id && typeof id === "object" ? (id as Record<string, unknown>) : {};
  const session =
    fields.session_id ?? headers.get("x-claude-code-session-id") ?? headers.get("x-session-id");
  if (typeof session !== "string" || !session) return;
  return createHmac("sha256", serverKey)
    .update(
      JSON.stringify([
        "privacy.v1",
        credential,
        typeof fields.device_id === "string" ? fields.device_id : null,
        session,
      ]),
    )
    .digest("hex");
}

export function outboundPrivacyMiddleware(
  boot: OutboundPrivacyMode,
  serverKey: Buffer = randomBytes(32),
  messages?: () => Promise<PrivacyOptions & { mode: OutboundPrivacyMode }>,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    let policy: (PrivacyOptions & { mode: OutboundPrivacyMode }) | undefined;
    if (messages && /^\/(?:v1\/)?messages(?:\/count_tokens)?$/.test(c.req.path)) {
      try {
        policy = await messages();
      } catch {
        return c.json(
          { type: "error", error: { type: "api_error", message: "Privacy settings unavailable" } },
          503,
        );
      }
    }
    const mode = policy?.mode ?? boot;
    if (
      mode === "off" ||
      (!textPath.test(c.req.path) &&
        !unsupportedPath.test(c.req.path) &&
        !(inferenceNamespace.test(c.req.path) && c.req.method !== "GET"))
    )
      return next();
    const reject = (error = new OutboundPrivacyError()) =>
      c.json(
        {
          type: "error",
          error: {
            type: "invalid_request_error",
            code: "outbound_privacy_unsupported",
            reason: error.reason,
            message: error.message,
          },
        },
        error.reason === "request_size" ? 413 : error.reason === "response" ? 502 : 400,
      );
    if (
      !textPath.test(c.req.path) ||
      c.req.method !== "POST" ||
      c.req.header("upgrade") ||
      c.req.header("x-codex-turn-state")
    )
      return reject();
    let privacy: ReturnType<typeof createOutboundPrivacy>;
    try {
      const input = c.get("messagesInput");
      const value: unknown = input
        ? input.native
        : JSON.parse(
            await boundedBody(c.req.raw.body, c.get("request_timeout")?.signal ?? c.req.raw.signal),
          );
      privacy = createOutboundPrivacy(
        mode,
        {
          images: policy?.images,
          signedHistory: policy?.signedHistory,
          contacts: policy?.contacts,
          projects: policy?.projects,
          terms: policy?.terms,
          scope: aliasScope(c.req.raw.headers, value, serverKey),
        },
        serverKey,
      );
      // Reserve the second copy before scanning, then charge actual expansion.
      if (input) input.reserveRewrite?.(Buffer.byteLength(input.requestJson));
      const masked = input ? privacy.maskMessages(value) : privacy.mask(value);
      const json = JSON.stringify(masked);
      if (input) {
        input.reserveRewrite?.(Buffer.byteLength(json));
        input.requestJson = json;
        input.native = masked;
      } else {
        const headers = new Headers(c.req.raw.headers);
        headers.delete("content-length");
        c.req.raw = new Request(c.req.raw, { body: json, headers });
        c.req.bodyCache = {};
      }
    } catch (error) {
      if (error instanceof RequestAdmissionError) {
        c.header("retry-after", "1");
        return c.json(
          { type: "error", error: { type: "overloaded_error", message: error.message } },
          503,
        );
      }
      return reject(error instanceof OutboundPrivacyError ? error : undefined);
    }
    // Includes classification and memory admission. The route masks again after
    // memory injection, using this same request's restoration authority.
    await outboundPrivacyContext.run(privacy, next);
    if (privacy.count() > 0) {
      c.get("logger")?.log("info", "privacy.masked", {
        trace_id: c.get("trace_id"),
        categories: privacy.categories(),
      });
    }
    if (!c.res.body) return;
    const headers = new Headers(c.res.headers);
    headers.delete("content-length");
    if (headers.get("content-type")?.includes("text/event-stream")) {
      const source = c.res.body.getReader();
      const iterator = privacy.restoreStream(decodedBody(source))[Symbol.asyncIterator]();
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const chunk = await iterator.next();
            if (chunk.done) controller.close();
            else controller.enqueue(encoder.encode(chunk.value));
          } catch (error) {
            controller.error(error);
            await source.cancel().catch(() => {});
            await iterator.return?.();
          }
        },
        async cancel(reason) {
          await source.cancel(reason).catch(() => {});
          await iterator.return?.();
        },
      });
      c.res = new Response(body, { status: c.res.status, headers });
    } else if (headers.get("content-type")?.includes("application/json")) {
      try {
        const value: unknown = JSON.parse(
          await boundedBody(c.res.body, c.get("request_timeout")?.signal ?? c.req.raw.signal),
        );
        c.res = new Response(JSON.stringify(privacy.restore(value)), {
          status: c.res.status,
          headers,
        });
      } catch {
        c.res = reject(new OutboundPrivacyError("response"));
      }
    }
  };
}
