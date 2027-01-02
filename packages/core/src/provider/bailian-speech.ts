import {
  MediaSpeechRequestSchema,
  type MediaSpeechTimestamp,
  MediaSpeechTimestampSchema,
  type MediaSpeechUsage,
} from "@helm/shared";
import { z } from "zod";
import { MediaHttpError } from "./media-http.js";
import {
  accumulateSpeechUsage,
  type SpeechClient,
  SpeechParameterError,
  type SpeechSocketConnector,
  speechMime,
} from "./media-speech.js";
import { runSpeechSession } from "./media-speech-session.js";
import { type OpenAIClientDeps, providerErrorScrubber } from "./openai.js";

const Control = z.object({
  header: z.object({
    event: z.string(),
    task_id: z.string().optional(),
    error_code: z.string().optional(),
    error_message: z.string().optional(),
  }),
  payload: z
    .object({
      output: z
        .object({
          type: z.string().optional(),
          original_text: z.string().optional(),
          sentence: z
            .object({
              words: z
                .array(
                  z.object({
                    text: z.string(),
                    begin_time: z.number().nonnegative(),
                    end_time: z.number().nonnegative(),
                  }),
                )
                .optional(),
            })
            .optional(),
        })
        .optional(),
      usage: z
        .object({
          characters: z.number().nonnegative().optional(),
          input_tokens: z.int().nonnegative().optional(),
          output_tokens: z.int().nonnegative().optional(),
        })
        .optional(),
    })
    .optional(),
});
export interface BailianSpeechTransport {
  url: string;
  connect: SpeechSocketConnector;
}
export function createBailianSpeechClient(
  deps: OpenAIClientDeps,
  transport: BailianSpeechTransport,
): SpeechClient & Required<Pick<SpeechClient, "openSpeechSession">> {
  const client: SpeechClient & Required<Pick<SpeechClient, "openSpeechSession">> = {
    async openSpeechSession(request, opts) {
      const req = MediaSpeechRequestSchema.parse({ ...request, input: "session" });
      if (!["mp3", "wav", "pcm"].includes(req.response_format))
        throw new SpeechParameterError("unsupported Bailian speech format");
      if (![8000, 16000, 22050, 24000, 44100, 48000].includes(req.sample_rate))
        throw new SpeechParameterError("unsupported Bailian sample_rate");
      const taskId = crypto.randomUUID();
      const signal = AbortSignal.any([
        AbortSignal.timeout(deps.config.timeoutMs ?? 60_000),
        ...(opts?.signal ? [opts.signal] : []),
      ]);
      const auth = deps.config.getAuthHeader
        ? await deps.config.getAuthHeader()
        : `Bearer ${deps.config.apiKey ?? ""}`;
      const socket = await transport.connect({
        url: transport.url,
        headers: { ...deps.config.extraHeaders?.(), Authorization: auth },
        signal,
      });
      let started = false;
      let produced = false;
      let billedCharacters = 0;
      const send = (action: string, payload: Record<string, unknown>) =>
        socket.send(
          JSON.stringify({ header: { action, task_id: taskId, streaming: "duplex" }, payload }),
        );
      return runSpeechSession({
        socket,
        request: req,
        signal,
        capabilities: { flush: false, cancel: false },
        start: () =>
          send("run-task", {
            task_group: "audio",
            task: "tts",
            function: "SpeechSynthesizer",
            model: req.model,
            parameters: {
              text_type: "PlainText",
              voice: req.voice,
              format: req.response_format,
              sample_rate: req.sample_rate,
              rate: req.speed,
              ...(req.timestamps ? { word_timestamp_enabled: true } : {}),
            },
            input: {},
          }),
        command: (type, text) =>
          send(type === "append" ? "continue-task" : "finish-task", {
            input: type === "append" ? { text } : {},
          }),
        async receive(data, emit) {
          if (data instanceof Uint8Array) {
            if (!started) throw new Error("speech audio before task-started");
            produced = true;
            emit({ type: "audio", audio: data });
            return;
          }
          const rawPacket: unknown = JSON.parse(data);
          const { header, payload } = Control.parse(rawPacket);
          if (header.task_id !== taskId) throw new Error("speech task identity mismatch");
          if (payload?.usage || payload?.output || header.event === "result-generated")
            produced = true;
          if (header.event === "task-failed")
            throw new MediaHttpError(
              !produced &&
                header.error_code === "InvalidParameter" &&
                header.error_message?.includes("[cosyvoice:]Engine error [411]")
                ? "rejected"
                : "unknown",
              "upstream_error",
              "Bailian speech task failed",
              providerErrorScrubber(deps.config, auth)(rawPacket),
            );
          if (header.event === "task-started") {
            started = true;
            return "started";
          }
          if (header.event === "result-generated" && payload?.output?.type === "sentence-end") {
            const words = payload.output.sentence?.words?.map((word) => ({
              text: word.text,
              startMs: word.begin_time,
              endMs: word.end_time,
            }));
            if (words?.length)
              emit({
                type: "timestamp",
                timestamp: MediaSpeechTimestampSchema.parse({
                  text: payload.output.original_text ?? words.map((word) => word.text).join(""),
                  startMs: words[0]?.startMs,
                  endMs: words.at(-1)?.endMs,
                  words,
                }),
              });
            if (payload.usage?.characters !== undefined) {
              if (payload.usage.characters < billedCharacters)
                throw new Error("speech cumulative usage decreased");
              emit({
                type: "usage",
                usage: { usage_characters: payload.usage.characters - billedCharacters },
              });
              billedCharacters = payload.usage.characters;
            }
          }
          if (header.event === "task-finished") {
            const { input_tokens, output_tokens } = payload?.usage ?? {};
            if (input_tokens !== undefined && output_tokens !== undefined)
              emit({ type: "usage", usage: { input_tokens, output_tokens } });
            return "completed";
          }
        },
      });
    },
    async *streamSpeech(raw, opts) {
      const req = MediaSpeechRequestSchema.parse(raw);
      const session = await client.openSpeechSession(req, opts);
      try {
        await session.append(req.input);
        await session.finish();
        yield* session.events;
      } finally {
        session.close();
      }
    },
    async ttsSpeech(raw, opts) {
      const req = MediaSpeechRequestSchema.parse(raw);
      const chunks: Uint8Array[] = [];
      let size = 0;
      const timestamps: MediaSpeechTimestamp[] = [];
      let usage: MediaSpeechUsage | undefined;
      for await (const event of client.streamSpeech(req, opts)) {
        if (event.type === "timestamp") timestamps.push(event.timestamp);
        if (event.type === "usage") usage = accumulateSpeechUsage(usage, event.usage);
        if (event.type === "audio") {
          size += event.audio.length;
          if (size > 16 * 1024 * 1024) throw new Error("speech response exceeds limit");
          chunks.push(event.audio);
        }
      }
      if (size === 0) throw new Error("speech completed without audio");
      return {
        audio: new Uint8Array(Buffer.concat(chunks)),
        contentType: speechMime(req.response_format),
        usage,
        ...(timestamps.length ? { timestamps } : {}),
      };
    },
  };
  return client;
}
