import {
  MediaSpeechRequestSchema,
  type MediaSpeechTimestamp,
  MediaSpeechTimestampSchema,
  type MediaSpeechUsage,
} from "@helm/shared";
import { z } from "zod";
import { readSSE } from "../protocol/streaming.js";
import { runtimeResponseWorkAdmission } from "../runtime/response-work-admission.js";
import { MediaHttpError } from "./media-http.js";
import {
  type SpeechClient,
  type SpeechEvent,
  SpeechParameterError,
  speechMime,
} from "./media-speech.js";
import { speechQueue } from "./media-speech-session.js";
import {
  type OpenAIClientDeps,
  providerErrorScrubber,
  readUpstreamErrorBody,
  safeUpstreamHeaders,
} from "./openai.js";

const Packet = z.object({
  code: z.number(),
  data: z.string().nullable().optional(),
  sentence: z
    .object({
      text: z.string(),
      words: z.array(
        z.object({
          word: z.string(),
          startTime: z.number().nonnegative(),
          endTime: z.number().nonnegative(),
        }),
      ),
    })
    .optional(),
  usage: z.object({ text_words: z.number().nonnegative() }).optional(),
});
const VoiceEvent = z.discriminatedUnion("event", [
  z.object({ event: z.literal("ready"), session_id: z.string().min(1) }),
  z.object({ event: z.literal("audio"), audio: z.string().min(1) }),
  Packet.shape.sentence.unwrap().extend({ event: z.literal("alignment") }),
  z.object({
    event: z.literal("final"),
    is_final: z.literal(true),
    reason: z.literal("TTS_STREAM_FINAL_REASON_CLOSED"),
  }),
  z.object({ event: z.literal("error") }),
]);
// Voice 3.0 sends newline-delimited JSON, including a final line without a newline.
async function* voicePackets(body: ReadableStream<Uint8Array>, deps: OpenAIClientDeps) {
  const admission = deps.responseWorkAdmission ?? runtimeResponseWorkAdmission();
  const claim = admission.acquire(0);
  if (!claim.ok)
    throw new MediaHttpError("unknown", "upstream_error", "Speech response capacity exceeded");
  const reader = body.getReader(),
    decoder = new TextDecoder("utf-8", { fatal: true });
  let tail = "",
    ready = false,
    final = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (!claim.lease.resize(Buffer.byteLength(tail) + (value?.byteLength ?? 0)).ok)
        throw new Error("Speech response capacity exceeded");
      const lines = (tail + decoder.decode(value, { stream: !done })).split("\n");
      tail = done ? "" : (lines.pop() ?? "");
      if (Buffer.byteLength(tail) > 4194304) throw new Error("Speech event too large");
      for (const line of lines) {
        if (!line.trim()) continue;
        if (final || Buffer.byteLength(line) > 4194304) throw new Error("Invalid speech event");
        const event = VoiceEvent.parse(JSON.parse(line));
        if (event.event === "error")
          throw new MediaHttpError("unknown", "upstream_error", "Voice synthesis failed");
        if (event.event === "ready" && !ready) {
          ready = true;
          continue;
        }
        if (!ready || event.event === "ready") throw new Error("Unexpected speech event");
        if (event.event === "audio") yield { code: 0, data: event.audio };
        if (event.event === "alignment") yield { code: 0, sentence: event };
        if (event.event === "final") final = true;
      }
      if (done) break;
    }
    if (final) yield { code: 20000000 };
  } finally {
    reader.releaseLock();
    claim.lease.release();
  }
}
async function* speechPackets(
  body: ReadableStream<Uint8Array>,
  deps: OpenAIClientDeps,
  voice3: boolean,
): AsyncIterable<unknown> {
  if (voice3) {
    yield* voicePackets(body, deps);
    return;
  }
  for await (const frame of readSSE(body, 4 * 1024 * 1024, deps.responseWorkAdmission)) {
    if (frame.data) yield JSON.parse(frame.data);
  }
}
export function createDoubaoSpeechClient(deps: OpenAIClientDeps): SpeechClient {
  const client: SpeechClient = {
    async *streamSpeech(raw, opts) {
      const req = MediaSpeechRequestSchema.parse(raw);
      const voice3 = req.model === "doubao-seed-tts-3.0";
      const base = deps.config.baseUrl.replace(/\/$/, "");
      if (
        voice3 &&
        (base !== "https://voice.cn-beijing.volces.com" ||
          !/^[a-zA-Z0-9_-]+$/.test(req.voice) ||
          (req.response_format === "opus" && req.sample_rate !== 48000))
      )
        throw new SpeechParameterError("Invalid Voice 3.0 origin, voice or sample rate");
      if (
        (!voice3 && req.model !== "seed-tts-2.0") ||
        !["mp3", "pcm", "opus"].includes(req.response_format) ||
        ![8000, 16000, 22050, 24000, 32000, 44100, 48000].includes(req.sample_rate)
      )
        throw new SpeechParameterError("unsupported Doubao model or audio format/sample rate");
      const signal = AbortSignal.any([
        AbortSignal.timeout(deps.config.timeoutMs ?? 120000),
        ...(opts?.signal ? [opts.signal] : []),
      ]);
      signal.throwIfAborted();
      const id = crypto.randomUUID();
      const format = req.response_format === "opus" ? "ogg_opus" : req.response_format;
      const body = JSON.stringify(
        voice3
          ? {
              text: req.input,
              model_id: req.model,
              output_format: { format, sample_rate: req.sample_rate },
              voice_settings: { speed: req.speed },
              ...(req.timestamps ? { enable_subtitle: true } : {}),
            }
          : {
              user: { uid: id },
              req_params: {
                text: req.input,
                speaker: req.voice,
                audio_params: {
                  format,
                  sample_rate: req.sample_rate,
                  speech_rate: Math.round((req.speed - 1) * 100),
                  ...(req.timestamps ? { enable_subtitle: true } : {}),
                },
              },
            },
      );
      let response: Response;
      try {
        response = await (deps.fetch ?? globalThis.fetch)(
          voice3
            ? base + "/api/v3/text-to-speech/" + encodeURIComponent(req.voice) + "/streaming"
            : base + "/api/v3/tts/unidirectional/sse",
          {
            method: "POST",
            redirect: "error",
            headers: {
              "Content-Type": "application/json",
              "X-Api-Key": deps.config.apiKey ?? "",
              ...(voice3
                ? { "X-Request-Id": id }
                : {
                    "X-Api-Resource-Id": "seed-tts-2.0",
                    "X-Api-Request-Id": id,
                    "X-Control-Require-Usage-Tokens-Return": "text_words",
                  }),
            },
            body,
            signal,
          },
        );
      } catch (cause) {
        throw new MediaHttpError(
          "unknown",
          "upstream_error",
          "speech outcome unknown",
          null,
          null,
          null,
          providerErrorScrubber(deps.config)(cause),
        );
      }
      if (!response.ok || !response.body) {
        const rawError = await readUpstreamErrorBody(
          response,
          providerErrorScrubber(deps.config),
          deps.responseWorkAdmission,
        );
        throw new MediaHttpError(
          [400, 401, 402, 403, 404, 413, 422, 429].includes(response.status)
            ? "rejected"
            : "unknown",
          "upstream_error",
          "speech upstream rejected request",
          rawError,
          response.status,
          providerErrorScrubber(deps.config)(safeUpstreamHeaders(response.headers)) as Record<
            string,
            string
          >,
        );
      }
      let sequence = 0,
        sawAudio = false;
      try {
        yield {
          type: "started",
          sequence: sequence++,
          format: req.response_format,
          sampleRate: req.sample_rate,
        };
        for await (const rawPacket of speechPackets(response.body, deps, voice3)) {
          const packet = Packet.parse(rawPacket);
          if (packet.code !== 0 && packet.code !== 20000000)
            throw new MediaHttpError(
              "unknown",
              "upstream_error",
              "Doubao speech business error",
              providerErrorScrubber(deps.config)(rawPacket),
              response.status,
              providerErrorScrubber(deps.config)(safeUpstreamHeaders(response.headers)) as Record<
                string,
                string
              >,
            );
          if (packet.data) {
            if (
              !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(packet.data)
            )
              throw new Error("invalid speech base64");
            sawAudio = true;
            yield {
              type: "audio",
              sequence: sequence++,
              audio: new Uint8Array(Buffer.from(packet.data, "base64")),
            };
          }
          if (packet.sentence?.words.length) {
            const words = packet.sentence.words.map((word) => ({
              text: word.word,
              startMs: word.startTime * 1000,
              endMs: word.endTime * 1000,
            }));
            yield {
              type: "timestamp",
              sequence: sequence++,
              timestamp: MediaSpeechTimestampSchema.parse({
                text: packet.sentence.text,
                startMs: words[0]?.startMs,
                endMs: words.at(-1)?.endMs,
                words,
              }),
            };
          }
          if (packet.code === 20000000) {
            if (!sawAudio) throw new Error("speech completed without audio");
            if (packet.usage)
              yield {
                type: "usage",
                sequence: sequence++,
                usage: {
                  text_words: packet.usage.text_words,
                  usage_characters: packet.usage.text_words,
                },
              };
            yield { type: "completed", sequence: sequence++ };
            return;
          }
        }
        throw new MediaHttpError(
          "unknown",
          "upstream_error",
          "speech stream ended before completion",
        );
      } finally {
        await response.body.cancel().catch(() => {});
      }
    },
    async ttsSpeech(raw, opts) {
      const req = MediaSpeechRequestSchema.parse(raw),
        chunks: Uint8Array[] = [],
        timestamps: MediaSpeechTimestamp[] = [];
      let size = 0,
        usage: MediaSpeechUsage | undefined;
      for await (const event of client.streamSpeech(req, opts)) {
        if (event.type === "audio") {
          size += event.audio.length;
          if (size > 16 * 1024 * 1024) throw new Error("speech response exceeds limit");
          chunks.push(event.audio);
        }
        if (event.type === "timestamp") timestamps.push(event.timestamp);
        if (event.type === "usage") usage = event.usage;
      }
      return {
        audio: new Uint8Array(Buffer.concat(chunks)),
        contentType: speechMime(req.response_format),
        usage,
        ...(timestamps.length ? { timestamps } : {}),
      };
    },
    async openSpeechSession(request, opts) {
      const req = MediaSpeechRequestSchema.parse({ ...request, input: "session" });
      const abort = new AbortController();
      const events = speechQueue<SpeechEvent>(128, 4 * 1024 * 1024, () => abort.abort());
      const signal = opts?.signal ? AbortSignal.any([opts.signal, abort.signal]) : abort.signal;
      let input = "",
        finished = false,
        closed = false;
      // This is a buffered session over Doubao's one-input HTTP API. Only finish dispatches.
      return {
        events,
        get dispatched() {
          return finished;
        },
        capabilities: { flush: false, cancel: false },
        async append(text) {
          if (finished || closed) throw new SpeechParameterError("speech session ended");
          if (input.length + text.length > 10000)
            throw new SpeechParameterError("speech input exceeds limit");
          input += text;
        },
        async flush() {
          throw new SpeechParameterError("flush unsupported");
        },
        async cancel() {
          throw new SpeechParameterError("cancel unsupported; close the session");
        },
        async finish() {
          if (finished || closed) throw new SpeechParameterError("speech session ended");
          finished = true;
          void (async () => {
            try {
              for await (const event of client.streamSpeech({ ...req, input }, { ...opts, signal }))
                events.push(event);
              events.end();
            } catch (error) {
              events.end(
                error instanceof Error ? error : new Error("Doubao speech outcome unknown"),
              );
            }
          })();
        },
        close() {
          closed = true;
          abort.abort();
          events.end();
        },
      };
    },
  };
  return client;
}
