import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import WebSocket from "ws";

const key = readFileSync(`${homedir()}/.config/codex/secrets/helm-bb74-realtime`, "utf8").trim();
const ws = new WebSocket("ws://127.0.0.1:18774/v1/realtime?model=qwen-audio-3.1-realtime-flash", {
  headers: { Authorization: `Bearer ${key}` },
});
const timer = setTimeout(() => {
  ws.terminate();
  throw Error("mock timed out");
}, 5000);
const types = new Set<string>();
let completed = false;
const append = () =>
  ws.send(
    JSON.stringify({
      type: "input_audio_buffer.append",
      audio: Buffer.alloc(3200, 3).toString("base64"),
    }),
  );
ws.on("message", (data) => {
  const e = JSON.parse(data.toString());
  types.add(e.type);
  switch (e.type) {
    case "session.created":
      ws.send(
        JSON.stringify({
          type: "session.update",
          session: {
            input_audio_format: "pcm",
            output_audio_format: "pcm",
            turn_detection: { type: "smart_turn_v2" },
            max_history_turns: 5,
            enable_speech_emotion: true,
          },
        }),
      );
      break;
    case "session.updated":
      assert.equal(e.session.max_history_turns, 5);
      append();
      break;
    case "response.created":
      if (completed) ws.send('{"type":"response.cancel"}');
      break;
    case "response.audio.delta":
      assert.equal(Buffer.from(e.delta, "base64").length, 4800);
      break;
    case "response.done":
      if (completed) {
        assert.equal(e.response.status, "cancelled");
        for (const type of [
          "input_audio_buffer.speech_started",
          "input_audio_buffer.speech_stopped",
          "conversation.item.input_audio_transcription.completed",
          "response.audio_transcript.delta",
          "response.audio_transcript.done",
          "response.audio.delta",
        ])
          assert(types.has(type));
        clearTimeout(timer);
        ws.close(1000);
        console.log(
          "PASS mock session, speech, transcript, 24 kHz PCM, usage, second turn cancelled",
        );
      } else {
        assert.equal(e.response.status, "completed");
        assert.equal(e.response.usage.total_tokens, 13);
        completed = true;
        append();
      }
      break;
    case "error":
      throw Error("unexpected gateway error");
  }
});
