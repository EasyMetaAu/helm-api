import { BailianShortAsrRequestSchema } from "@helm/shared";
import { z } from "zod";
import { readSSE } from "../protocol/streaming.js";
import {
  createMediaHttpTransport,
  MediaHttpError,
  mediaBaseUrl,
  parseMediaInput,
} from "./media-http.js";
import {
  createOpenAIClient,
  type OpenAIClientDeps,
  type ProviderCallOptions,
  providerErrorScrubber,
  readUpstreamErrorBody,
  safeUpstreamHeaders,
} from "./openai.js";

export const BAILIAN_SHORT_ASR_PROFILE = "qwen3-asr-flash-chat";
export const parseBailianShortAsrRequest = (value: unknown) =>
  BailianShortAsrRequestSchema.parse(value);
const audioPath = "/services/aigc/multimodal-generation/generation";
const audioModel = "qwen-audio-3.1-asr-flash";
type ShortRequest = ReturnType<typeof parseBailianShortAsrRequest>;
const AudioPacket = z.object({
  request_id: z.string().min(1),
  output: z.object({
    text: z.string(),
    sentence: z.object({ sentence_end: z.boolean() }).optional(),
  }),
  usage: z
    .object({
      input_tokens: z.number().int().nonnegative(),
      output_tokens: z.number().int().nonnegative(),
      total_tokens: z.number().int().nonnegative(),
    })
    .optional(),
});
function audioFormat(body: ShortRequest) {
  const user = body.messages.at(-1);
  if (user?.role !== "user" || body.asr_options?.enable_itn !== undefined) return undefined;
  const data = user.content[0]?.input_audio.data;
  if (!data) return undefined;
  const ext = data.startsWith("data:")
    ? data.slice(11, data.indexOf(";"))
    : new URL(data).pathname.match(/\.([a-z0-9]+)$/i)?.[1];
  const format = ext
    ?.toLowerCase()
    .replace(/^mpeg$/, "mp3")
    .replace(/^x-wav$/, "wav");
  return format && ["mp3", "wav", "opus", "flac", "m4a", "aac", "ogg", "mp4"].includes(format)
    ? format
    : undefined;
}
export function needsLegacyShortAsr(value: object) {
  const parsed = BailianShortAsrRequestSchema.safeParse({ ...value, model: audioModel });
  return parsed.success && !audioFormat(parsed.data);
}
function nativeBody(body: ShortRequest) {
  const format = audioFormat(body);
  if (!format) throw new Error("Expected a supported audio format and options");
  const messages = body.messages.map((m) =>
    m.role === "system" ? { role: "user", content: [{ type: "input_text", text: m.content }] } : m,
  );
  const language = body.asr_options?.language;
  return {
    model: body.model,
    input: { messages },
    parameters: { format, ...(language ? { language_hints: [language] } : {}) },
  };
}
function chatUsage(packet: z.infer<typeof AudioPacket>) {
  const usage = packet.usage;
  return (
    usage && {
      prompt_tokens: usage.input_tokens,
      completion_tokens: usage.output_tokens,
      total_tokens: usage.total_tokens,
    }
  );
}
function asChat(raw: unknown) {
  const packet = AudioPacket.parse(raw);
  return {
    id: packet.request_id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: audioModel,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: packet.output.text },
        finish_reason: "stop",
      },
    ],
    usage: chatUsage(packet),
  };
}
/** Native Chat only. Lane isolation / no ordinary text fallback remains the gateway's responsibility. */
export function createBailianAsrClient(deps: OpenAIClientDeps) {
  const unary = createMediaHttpTransport(deps, "bailian");
  const compatibleBase = (value: string) =>
    `${mediaBaseUrl(value, "bailian").origin}/compatible-mode/v1`;
  const baseUrl = compatibleBase(deps.config.baseUrl);
  const resolve = deps.config.resolveBaseUrl;
  const doFetch = deps.fetch ?? globalThis.fetch;
  const chat = createOpenAIClient({
    ...deps,
    fetch: async (url, init) => {
      const response = await doFetch(url, { ...init, redirect: "manual" });
      // The generic Chat transport retries overloads independently of connectRetries.
      // A paid ASR call has no idempotency guarantee; stop that policy at its fetch seam.
      if (response.status === 503 || response.status === 529) {
        const rawError = await readUpstreamErrorBody(
          response,
          providerErrorScrubber(
            deps.config,
            new Headers(init?.headers).get("Authorization") ?? undefined,
          ),
          deps.responseWorkAdmission,
        );
        throw new MediaHttpError(
          "unknown",
          "upstream_error",
          "ASR upstream overloaded",
          rawError,
          response.status,
          providerErrorScrubber(deps.config)(safeUpstreamHeaders(response.headers)) as Record<
            string,
            string
          >,
        );
      }
      return response;
    },
    config: {
      ...deps.config,
      baseUrl,
      connectRetries: 0,
      onUnauthorized: undefined,
      resolveBaseUrl: resolve ? async () => compatibleBase(await resolve()) : undefined,
    },
  });
  return {
    async chatCompletion(body: Record<string, unknown>, opts?: ProviderCallOptions) {
      const parsed = parseMediaInput(() => parseBailianShortAsrRequest({ ...body, stream: false }));
      if (parsed.model === audioModel)
        return unary(
          {
            path: audioPath,
            disableDashScopeSse: true,
            body: parseMediaInput(() => nativeBody(parsed)),
            parse: asChat,
            isRejection: (raw) => raw.code !== undefined,
          },
          opts,
        );
      return unary(
        {
          path: "/chat/completions",
          compatible: true,
          body: parsed,
          isRejection: (raw) => raw.error !== undefined,
          parse: (value) =>
            z
              .object({ choices: z.array(z.record(z.string(), z.unknown())).min(1) })
              .passthrough()
              .parse(value),
        },
        opts,
      );
    },
    async *chatCompletionStream(body: Record<string, unknown>, opts?: ProviderCallOptions) {
      const parsed = parseMediaInput(() => parseBailianShortAsrRequest({ ...body, stream: true }));
      if (parsed.model !== audioModel) {
        yield* chat.chatCompletionStream(parsed, { ...opts, overloadRetry: undefined });
        return;
      }
      const payload = parseMediaInput(() => nativeBody(parsed));
      const cfg = deps.config;
      const base = mediaBaseUrl(resolve ? await resolve() : cfg.baseUrl, "bailian");
      const headers = new Headers(cfg.extraHeaders?.());
      headers.set(
        "authorization",
        cfg.getAuthHeader ? await cfg.getAuthHeader() : "Bearer " + cfg.apiKey,
      );
      headers.set("content-type", "application/json");
      headers.set("x-dashscope-sse", "enable");
      headers.delete("x-dashscope-async");
      const signal = AbortSignal.any([
        AbortSignal.timeout(cfg.timeoutMs ?? 120000),
        ...(opts?.signal ? [opts.signal] : []),
      ]);
      const response = await doFetch(base.origin + "/api/v1" + audioPath, {
        method: "POST",
        headers,
        signal,
        redirect: "manual",
        body: JSON.stringify(payload),
      });
      if (!response.ok || !response.body) {
        const error = await readUpstreamErrorBody(
          response,
          providerErrorScrubber(cfg, headers.get("authorization") ?? undefined),
          deps.responseWorkAdmission,
        );
        throw new MediaHttpError(
          "unknown",
          "upstream_error",
          "ASR stream rejected",
          error,
          response.status,
        );
      }
      const created = Math.floor(Date.now() / 1000);
      let completed = "",
        last: z.infer<typeof AudioPacket> | undefined;
      const chunk = (id: string, choices: unknown[], usage?: ReturnType<typeof chatUsage>) =>
        "data: " +
        JSON.stringify({
          id,
          model: audioModel,
          object: "chat.completion.chunk",
          created,
          choices,
          usage,
        }) +
        "\n\n";
      for await (const frame of readSSE(
        response.body,
        4 * 1024 * 1024,
        deps.responseWorkAdmission,
      )) {
        if (!frame.data || frame.data === "[DONE]") continue;
        const packet = AudioPacket.parse(JSON.parse(frame.data));
        last = packet;
        // Only commit stable prefixes. Interim hypotheses can revise earlier words.
        if (!packet.output.sentence?.sentence_end) continue;
        if (!packet.output.text.startsWith(completed))
          throw new Error("ASR revised committed text");
        const content = packet.output.text.slice(completed.length);
        if (content)
          yield chunk(packet.request_id, [{ index: 0, delta: { content }, finish_reason: null }]);
        completed = packet.output.text;
      }
      if (!last?.usage || last.output.sentence?.sentence_end === false)
        throw new Error("Incomplete ASR stream");
      if (!last.output.text.startsWith(completed)) throw new Error("ASR revised committed text");
      const tail = last.output.text.slice(completed.length);
      yield chunk(last.request_id, [
        { index: 0, delta: tail ? { content: tail } : {}, finish_reason: "stop" },
      ]);
      if (parsed.stream_options?.include_usage) yield chunk(last.request_id, [], chatUsage(last));
      yield "data: [DONE]\n\n";
    },
  };
}
