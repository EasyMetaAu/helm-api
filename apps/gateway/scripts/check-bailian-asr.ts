import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import WebSocket from "ws";

const url = "ws://127.0.0.1:18775/v1/realtime?model=qwen3-asr-flash-realtime";
const key = readFileSync(homedir() + "/.config/codex/secrets/helm-bb74-asr", "utf8").trim();
const denied = new WebSocket(url);
denied.on("error", () => {});
await new Promise<void>((resolve, reject) =>
  denied
    .on("unexpected-response", (_r, res) => {
      res.resume();
      denied.terminate();
      res.statusCode === 401 ? resolve() : reject(Error("auth"));
    })
    .once("open", () => reject(Error("no auth"))),
);
for (const vad of [true, false]) {
  const ws = new WebSocket(url, { headers: { Authorization: "Bearer " + key } });
  const timeout = setTimeout(() => ws.terminate(), 5000);
  let eventId = 0,
    completed = 0,
    partial = 0,
    finished = false,
    flushing = false;
  const send = (type: string, data: object = {}) =>
    ws.send(JSON.stringify({ type, event_id: "evt_" + ++eventId, ...data }));
  const append = (n: number) =>
    send("input_audio_buffer.append", { audio: Buffer.alloc(3200, n).toString("base64") });
  ws.on("message", (d) => {
    const event = JSON.parse(d.toString());
    assert(!event.type.startsWith("response.") && event.type !== "error");
    switch (event.type) {
      case "session.created":
        send("session.update", {
          session: {
            input_audio_format: "pcm",
            sample_rate: 16000,
            input_audio_transcription: { language: "en" },
            turn_detection: vad
              ? { type: "server_vad", threshold: 0, silence_duration_ms: 800 }
              : null,
          },
        });
        break;
      case "session.updated":
        append(1);
        if (vad) {
          for (let i = 0; i < 8; i++) append(0);
        } else {
          send("input_audio_buffer.commit");
          send("session.finish");
          flushing = true;
        }
        break;
      case "conversation.item.input_audio_transcription.text":
        assert(event.text + event.stash);
        partial++;
        break;
      case "conversation.item.input_audio_transcription.completed":
        assert(event.transcript);
        completed++;
        if (vad && completed === 1) {
          assert(!flushing);
          append(2);
          send("session.finish");
          flushing = true;
        }
        break;
      case "session.finished":
        finished = true;
        ws.close();
        break;
    }
  });
  await once(ws, "close");
  clearTimeout(timeout);
  assert(finished && flushing);
  assert.equal(completed, vad ? 2 : 1);
  assert(partial >= completed);
}
console.log("PASS 401, manual commit, VAD preview and segment while held, final flush, no replies");
