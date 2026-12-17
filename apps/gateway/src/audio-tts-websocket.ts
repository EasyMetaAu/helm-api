import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { SpeechSession, SpeechSocketConnector } from "@helm/core";
import {
  accumulateSpeechUsage,
  SpeechAccountingError,
  speechQueue,
  UpstreamError,
} from "@helm/core";
import {
  MediaSpeechCommandSchema,
  type MediaSpeechUsage,
  type MediaSpendRecord,
} from "@helm/shared";
import WebSocket, { WebSocketServer } from "ws";
import { codexWebSocketAgent } from "./codex-responses-websocket.js";
import type { RealtimeWebSocketUpgradeServer } from "./realtime-websocket.js";
import { estimateVoiceUsd, voiceCharacters } from "./routes/audio-estimate.js";
import {
  type AudioSpeechRouteDeps,
  acquireSpeechLease,
  admitSpeechIdentity,
  isUnbilledSpeechFailure,
  resolveSpeechSelection,
  SpeechAdmissionError,
  type SpeechSelection,
} from "./routes/audio-speech.js";
import { errorDetailOf } from "./routes/execute.js";
import { websocketUpstreamError } from "./websocket-upstream-error.js";

const MAX_BYTES = 1024 * 1024;
async function send(socket: WebSocket, text: string): Promise<void> {
  if (
    socket.readyState !== WebSocket.OPEN ||
    socket.bufferedAmount + Buffer.byteLength(text) > MAX_BYTES
  )
    throw new Error("speech socket backpressure");
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("speech slow consumer")), 10_000);
    timer.unref();
    socket.send(text, (error) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    });
  });
}
/** Reuses ws plus the gateway's configured proxy; does not pool authenticated connections. */
export function createSpeechSocketConnector(
  proxy?: Parameters<typeof codexWebSocketAgent>[0],
): SpeechSocketConnector {
  return async ({ url, headers, signal }) => {
    if (new URL(url).protocol !== "wss:") throw new Error("speech upstream must use wss");
    signal.throwIfAborted();
    const ws = new WebSocket(url, {
      headers,
      agent: codexWebSocketAgent(proxy),
      maxPayload: MAX_BYTES,
      perMessageDeflate: false,
      handshakeTimeout: 10_000,
    });
    const queue = speechQueue<string | Uint8Array>(64, 4 * MAX_BYTES, () => ws.terminate());
    const close = () => {
      signal.removeEventListener("abort", abort);
      queue.end();
      ws.terminate();
    };
    const abort = () => {
      queue.end(new Error("speech aborted"));
      ws.terminate();
    };
    signal.addEventListener("abort", abort, { once: true });
    ws.on("message", (data, binary) => {
      const buffer = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
      queue.push(binary ? new Uint8Array(buffer) : buffer.toString("utf8"));
    });
    ws.on("error", () => queue.end(new Error("speech upstream socket failed")));
    ws.on("close", () => {
      signal.removeEventListener("abort", abort);
      queue.end();
    });
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once("open", () => resolve());
        ws.once("error", () => reject(new Error("speech upstream connection failed")));
        ws.once("close", () => reject(new Error("speech upstream closed during handshake")));
        ws.once("unexpected-response", (request, response) => {
          void websocketUpstreamError(
            response,
            new Headers(headers).get("Authorization") ?? undefined,
          ).then((error) => {
            reject(error);
            request.destroy();
          });
        });
      });
    } catch (error) {
      close();
      throw error;
    }
    return { messages: queue, send: (text) => send(ws, text), close };
  };
}
export interface AudioTtsWebSocketOptions {
  server: RealtimeWebSocketUpgradeServer;
  deps: AudioSpeechRouteDeps;
  maxConnections?: number;
  idleTimeoutMs?: number;
  sessionTimeoutMs?: number;
}
export function isAudioTtsWebSocketPath(raw: string | undefined): boolean {
  try {
    return new URL(raw ?? "", "http://helm.internal").pathname === "/v1/audio/tts";
  } catch {
    return false;
  }
}
function reject(socket: Duplex, status: number) {
  const body = JSON.stringify({
    error: { code: "speech_admission_failed", message: "speech websocket admission failed" },
  });
  socket.end(
    `HTTP/1.1 ${status} Rejected\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
}
export function mountAudioTtsWebSocket({
  server,
  deps,
  maxConnections = 128,
  idleTimeoutMs = 30_000,
  sessionTimeoutMs = 120_000,
}: AudioTtsWebSocketOptions) {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 64 * 1024,
    perMessageDeflate: false,
  });
  const active = new Set<AbortController>();
  let closing = false;
  const upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!isAudioTtsWebSocketPath(request.url)) return;
    if (closing || active.size >= maxConnections) {
      reject(socket, 503);
      return;
    }
    const abort = new AbortController();
    active.add(abort);
    const earlyClose = () => abort.abort();
    socket.once("close", earlyClose);
    void (async () => {
      let lease: Awaited<ReturnType<typeof acquireSpeechLease>> | undefined,
        ws: WebSocket | undefined,
        session: SpeechSession | undefined,
        selection: SpeechSelection | undefined,
        usage: MediaSpeechUsage | undefined;
      let spend: MediaSpendRecord | undefined;
      let textLimit: number | undefined,
        textCharacters = 0,
        voiceUnits = 0;
      let done = false,
        started = false;
      let unbilledFailure = false;
      let upstreamFailure: unknown;
      const traceId = crypto.randomUUID();
      let identity: Awaited<ReturnType<typeof admitSpeechIdentity>> | undefined;
      const timer = setTimeout(() => abort.abort(), sessionTimeoutMs);
      timer.unref();
      let idle: ReturnType<typeof setTimeout> | undefined;
      const resetIdle = () => {
        clearTimeout(idle);
        idle = setTimeout(() => abort.abort(), idleTimeoutMs);
        idle.unref();
      };
      const end = async (status: "completed" | "error" | "canceled") => {
        if (done) return;
        done = true;
        const notSent = unbilledFailure || session?.dispatched === false;
        clearTimeout(timer);
        clearTimeout(idle);
        active.delete(abort);
        socket.off("close", earlyClose);
        abort.abort();
        session?.close();
        if (ws?.readyState === WebSocket.OPEN) {
          const closingSocket = ws;
          closingSocket.close(status === "completed" ? 1000 : 1011);
          const forceClose = setTimeout(() => closingSocket.terminate(), 1000);
          forceClose.unref();
          closingSocket.once("close", () => clearTimeout(forceClose));
        } else if (!ws) socket.destroy();
        try {
          if (identity && selection) {
            if (spend && deps.accounting)
              spend =
                (await deps.accounting.settle(
                  spend,
                  selection.pricing,
                  usage,
                  status === "completed",
                  notSent,
                )) ?? spend;
            if (identity.caps?.budget && deps.settleBudget)
              await deps.settleBudget(
                identity.keyId,
                spend ? { ...identity.caps.budget, spendUsd: null } : identity.caps.budget,
                { requests: 1, tokens: 0, costUsd: null },
                Date.now(),
              );
            await deps.record?.({
              identity,
              selection,
              usage,
              status,
              requestId: traceId,
              traceId,
              costUsd:
                spend?.costUsd ??
                (status === "completed" ? estimateVoiceUsd(selection, voiceUnits) : null),
              operationId: spend?.id,
              errorDetail:
                upstreamFailure === undefined ? undefined : errorDetailOf(upstreamFailure),
            });
          }
        } catch {
          console.warn(
            JSON.stringify({ event: "media.speech_accounting_failed", trace_id: traceId }),
          );
        } finally {
          await lease?.release();
        }
      };
      abort.signal.addEventListener(
        "abort",
        () => {
          void end("canceled").catch(() => {});
        },
        { once: true },
      );
      try {
        const header = request.headers.authorization;
        identity = await admitSpeechIdentity(
          deps,
          /^Bearer\s+(.+)$/.exec(header ?? "")?.[1] ?? null,
          request.headers["user-agent"] ?? null,
          !!deps.accounting,
        );
        abort.signal.throwIfAborted();
        lease = await acquireSpeechLease(deps, identity, abort.signal);
        if (done || abort.signal.aborted) {
          await lease.release();
          return;
        }
        lease.signal.addEventListener("abort", () => abort.abort(), { once: true });
        ws = await new Promise<WebSocket>((resolve, rejectUpgrade) => {
          try {
            wss.handleUpgrade(request, socket, head, resolve);
          } catch (error) {
            rejectUpgrade(error);
          }
        });
        const client = ws;
        const account = identity;
        resetIdle();
        const commands = speechQueue<string>(32, 128 * 1024, () => abort.abort());
        client.on("message", (data, binary) => {
          resetIdle();
          if (binary) {
            void end("error").catch(() => {});
            return;
          }
          commands.push(data.toString());
        });
        client.on("close", () => {
          commands.end();
          void end("canceled").catch(() => {});
        });
        client.on("error", () => {
          commands.end();
          void end("error").catch(() => {});
        });
        for await (const raw of commands) {
          if (done) break;
          const parsed = MediaSpeechCommandSchema.safeParse(JSON.parse(raw));
          if (!parsed.success)
            throw new SpeechAdmissionError(400, "invalid_command", "invalid speech command");
          const command = parsed.data;
          if (command.type === "start") {
            if (started)
              throw new SpeechAdmissionError(
                400,
                "invalid_order",
                "speech session already started",
              );
            started = true;
            selection = await resolveSpeechSelection(
              deps,
              command.request.model,
              account,
              command.request.voice,
              command.request.response_format,
            );
            if (!selection.client.openSpeechSession)
              throw new SpeechAdmissionError(
                422,
                "unsupported_profile",
                "speech sessions are unavailable",
              );
            const { max_input_characters, ...input } = command.request;
            const speechRequest = {
              ...input,
              sample_rate: input.sample_rate ?? selection.defaultSampleRate ?? 32000,
            };
            textLimit = max_input_characters;
            if (account.caps?.budget?.spendUsd != null && textLimit === undefined)
              throw new SpeechAdmissionError(
                422,
                "media_pricing_unavailable",
                "spend-capped sessions require max_input_characters",
              );
            if (deps.accounting) {
              spend = await deps.accounting.reserve({
                id: crypto.randomUUID(),
                keyId: account.keyId,
                alias: selection.alias,
                model: selection.model,
                pricing: selection.pricing,
                caps: account.caps?.budget,
                request: {
                  ...speechRequest,
                  model: selection.model,
                  stream: true,
                  input: " ".repeat(textLimit ?? 1),
                },
              });
              if (max_input_characters !== undefined || speechRequest.output === "json")
                await send(
                  client,
                  JSON.stringify({
                    type: "accounting",
                    operationId: spend.id,
                    state: spend.state,
                    reservedUsd: spend.reservedUsd,
                  }),
                );
            }
            session = await selection.client.openSpeechSession(
              { ...speechRequest, model: selection.model },
              { signal: lease.signal },
            );
            if (done) {
              session.close();
              break;
            }
            const current = session;
            void (async () => {
              try {
                for await (const event of current.events) {
                  if (done) break;
                  resetIdle();
                  if (event.type === "usage") usage = accumulateSpeechUsage(usage, event.usage);
                  await send(
                    client,
                    JSON.stringify(
                      event.type === "audio"
                        ? { ...event, audio: Buffer.from(event.audio).toString("base64") }
                        : event,
                    ),
                  );
                  if (event.type === "error") {
                    upstreamFailure = new UpstreamError(
                      "upstream_error",
                      "speech session failed",
                      event,
                    );
                    await end("error");
                    return;
                  }
                  if (event.type === "completed") {
                    await end("completed");
                    return;
                  }
                }
                if (!done) await end("error");
              } catch (error) {
                upstreamFailure = error;
                unbilledFailure = isUnbilledSpeechFailure(error);
                if (!done) {
                  await send(
                    client,
                    JSON.stringify({
                      type: "error",
                      code: "upstream_error",
                      message: "speech session failed",
                    }),
                  ).catch(() => {});
                  await end("error");
                }
              }
            })().catch(() => {});
          } else {
            if (!session)
              throw new SpeechAdmissionError(
                400,
                "invalid_order",
                "start the speech session first",
              );
            if (
              (command.type === "flush" || command.type === "cancel") &&
              !session.capabilities[command.type]
            ) {
              await send(
                client,
                JSON.stringify({
                  type: "error",
                  code: "unsupported_command",
                  message: `${command.type} is unsupported for this speech profile`,
                }),
              );
              continue;
            }
            if (command.type === "append") {
              const next = textCharacters + Array.from(command.text).length;
              if (textLimit !== undefined && next > textLimit)
                throw new SpeechAdmissionError(
                  422,
                  "input_limit_exceeded",
                  "speech session input bound exceeded",
                );
              textCharacters = next;
              if (selection?.model === "doubao-seed-tts-3.0")
                voiceUnits += voiceCharacters(command.text);
              await session.append(command.text);
            } else await session[command.type]();
          }
        }
      } catch (error) {
        upstreamFailure = error;
        // Command validation after a session opened cannot undo earlier dispatches.
        unbilledFailure = !session && isUnbilledSpeechFailure(error);
        if (!ws && !socket.destroyed)
          reject(socket, error instanceof SpeechAdmissionError ? error.status : 503);
        if (ws?.readyState === WebSocket.OPEN)
          await send(
            ws,
            JSON.stringify({
              type: "error",
              code:
                error instanceof SpeechAdmissionError || error instanceof SpeechAccountingError
                  ? error.code
                  : "speech_failed",
              message:
                error instanceof SpeechAdmissionError ? error.message : "speech session failed",
            }),
          ).catch(() => {});
        await end("error");
      }
    })().catch(() => {
      abort.abort();
      socket.destroy();
    });
  };
  server.on("upgrade", upgrade);
  return {
    async close() {
      closing = true;
      server.off("upgrade", upgrade);
      for (const controller of active) controller.abort();
      for (const ws of wss.clients) ws.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}
