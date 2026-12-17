// Loopback only. No database, external endpoints, provider credentials or payload logs.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { generateKey, hashKey, loadConfig, loadRuntimeCatalog } from "@helm/core";
import { WebSocketServer } from "ws";
import { BAILIAN_REALTIME_MODEL, createBailianRealtime } from "../src/bailian-realtime.js";
import { ASR_MODEL } from "../src/realtime-asr.js";
import { createRealtimeCallRegistry } from "../src/realtime-call-registry.js";
import {
  installRealtimeWebSocketBridge,
  isRealtimeWebSocketPath,
} from "../src/realtime-websocket.js";

import { buildProviderClients } from "../src/server.js";

const asr = process.argv.includes("--asr");
const model = asr ? ASR_MODEL : BAILIAN_REALTIME_MODEL;
const port = asr ? 18775 : 18774;
const dir = `${homedir()}/.config/codex/secrets`;
mkdirSync(dir, { recursive: true, mode: 0o700 });
const file = dir + (asr ? "/helm-bb74-asr" : "/helm-bb74-realtime");
try {
  writeFileSync(file, generateKey().plaintext, { flag: "wx", mode: 0o600 });
} catch (error) {
  if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
}
const hash = hashKey(readFileSync(file, "utf8").trim());
const upstreamKey = randomUUID();
const configDir = fileURLToPath(new URL("../../../config/", import.meta.url));
const provider = loadConfig({ configDir, env: {} }).providers.find(
  (p) => p.name === "bailian" && p.type === "bailian-media",
);
const entry = provider?.models.find((m) => m.provider_model === model);
if (!provider || !entry) throw Error("Missing realtime provider");
process.env.HELM_LOCAL_MOCK_KEY = upstreamKey;
const client = buildProviderClients(
  [{ ...provider, api_key_env: "HELM_LOCAL_MOCK_KEY" }],
  "",
  5000,
).get(provider.name);
delete process.env.HELM_LOCAL_MOCK_KEY;
const target = await client?.bailianRealtime?.(model);
if (!target) throw Error("No Bailian client");
const wire = new URL(target.url);
const mock = new WebSocketServer({ host: "127.0.0.1", port: 0, perMessageDeflate: false });
await once(mock, "listening");
const address = mock.address();
if (!address || typeof address === "string") throw Error("no address");
const route = `/api-ws/v1/realtime?model=${model}`;
const tone = Buffer.alloc(4800);
for (let i = 0; i < 2400; i++)
  tone.writeInt16LE(Math.round(1800 * Math.sin((i * 2 * Math.PI * 440) / 24000)), 2 * i);
mock.on("connection", (socket, req) => {
  if (req.url !== route || req.headers.authorization !== `Bearer ${upstreamKey}`)
    return socket.terminate();
  const send = (type: string, fields: object = {}) =>
    socket.send(JSON.stringify({ type, event_id: randomUUID(), ...fields }));
  const session = { id: randomUUID(), model: model };
  send("session.created", { session });
  if (asr) {
    let vad = false,
      quiet = 0,
      limit = 800,
      item = "",
      heard = false;
    const emit = (suffix: string, fields: object) =>
      send("conversation.item.input_audio_transcription." + suffix, {
        item_id: item,
        content_index: 0,
        language: "en",
        ...fields,
      });
    const flush = () => {
      if (!heard) return;
      if (vad) send("input_audio_buffer.speech_stopped", { item_id: item });
      send("input_audio_buffer.committed", { item_id: item });
      if (!vad) emit("text", { text: "Hello", stash: " world" });
      emit("completed", { transcript: "Hello world." });
      heard = false;
      quiet = 0;
    };
    socket.on("message", (raw) => {
      const e = JSON.parse(raw.toString());
      switch (e.type) {
        case "session.update":
          vad = !!e.session.turn_detection;
          limit = e.session.turn_detection?.silence_duration_ms ?? 800;
          send("session.updated", { session: { ...session, ...e.session } });
          break;
        case "input_audio_buffer.append": {
          const pcm = Buffer.from(e.audio, "base64");
          if (pcm.some((n) => n !== 0)) {
            quiet = 0;
            if (!heard) {
              heard = true;
              item = "item_" + randomUUID();
              if (vad) {
                send("input_audio_buffer.speech_started", { item_id: item });
                emit("text", { text: "Hello", stash: " world" });
              }
            }
          } else if (vad && heard) {
            quiet += pcm.length / 32;
            if (quiet >= limit) flush();
          }
          break;
        }
        case "input_audio_buffer.commit":
          flush();
          break;
        case "session.finish":
          flush();
          send("session.finished");
          break;
      }
    });
    socket.on("error", () => socket.terminate());
    return;
  }
  let timer: NodeJS.Timeout | undefined;
  let responseId: string | undefined;
  const finish = (status: string) => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (responseId)
      send("response.done", {
        response: {
          id: responseId,
          status,
          ...(status === "completed"
            ? { usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 } }
            : { status_details: { type: "cancelled", reason: "client_cancelled" } }),
        },
      });
    responseId = undefined;
  };
  socket.on("message", (raw) => {
    const event = JSON.parse(raw.toString());
    switch (event.type) {
      case "session.update":
        send("session.updated", { session: { ...event.session, ...session } });
        break;
      case "response.cancel":
        finish("cancelled");
        break;
      case "input_audio_buffer.append": {
        if (
          timer ||
          typeof event.audio !== "string" ||
          !Buffer.from(event.audio, "base64").some((b) => b !== 0)
        )
          break;
        const item_id = randomUUID();
        send("input_audio_buffer.speech_started", { item_id, audio_start_ms: 0 });
        timer = setTimeout(() => {
          send("input_audio_buffer.speech_stopped", { item_id, audio_end_ms: 300 });
          send("input_audio_buffer.committed", { item_id });
          send("conversation.item.input_audio_transcription.completed", {
            item_id,
            content_index: 0,
            transcript: "Hello.",
          });
          responseId = randomUUID();
          send("response.created", { response: { id: responseId, status: "in_progress" } });
          timer = setTimeout(() => {
            const ref = {
              response_id: responseId,
              item_id: randomUUID(),
              output_index: 0,
              content_index: 0,
            };
            const transcript = "Hello! How are you today?";
            send("response.audio_transcript.delta", { ...ref, delta: transcript });
            send("response.audio.delta", { ...ref, delta: tone.toString("base64") });
            send("response.audio_transcript.done", { ...ref, transcript });
            send("response.audio.done", ref);
            finish("completed");
          }, 350);
        }, 300);
        break;
      }
      default:
        send("error", {
          error: { type: "invalid_request_error", message: "unsupported mock event" },
        });
    }
  });
  socket.on("close", () => clearTimeout(timer));
  socket.on("error", () => socket.terminate());
});

const server = createServer((req, res) => {
  res.writeHead(req.url === "/healthz" ? 200 : 404, { "content-type": "application/json" });
  res.end(JSON.stringify({ mode: "local-mock", model: model }));
});
server.on("upgrade", (req, socket) => {
  if (!isRealtimeWebSocketPath(req.url)) socket.destroy();
});
const bridge = installRealtimeWebSocketBridge({
  server,
  registry: createRealtimeCallRegistry(),
  resolveKey: async () => null,
  maxConnections: 8,
  prepareBailian: createBailianRealtime({
    authenticate: async (key) =>
      key && hashKey(key) === hash
        ? { keyId: "local", accountId: "local", caps: { allowCustomModel: true } }
        : null,
    resolve: async (requested) =>
      requested !== model
        ? null
        : {
            pricing: loadRuntimeCatalog({ configDir }).get(entry.alias)?.pricing.media,
            alias: entry.alias,
            connect: async () => ({
              url: `ws://127.0.0.1:${address.port}${wire.pathname}${wire.search}`,
              headers: target.headers,
            }),
          },
    defaultTpm: () => 0,
    rate: async () => true,
    reserve: async () => true,
    concurrencyGate: { acquire: async () => ({ ok: true, release: () => {} }) },
    record: async () => {},
    onFailure: (stage) => console.error(stage),
  }),
});
server.listen(port, "127.0.0.1");
await once(server, "listening");
console.log("Helm realtime mock listening on 127.0.0.1:" + port);
const stop = async () => {
  server.close();
  await bridge.close();
  mock.close();
};
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
