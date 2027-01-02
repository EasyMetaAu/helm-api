import { describe, expect, it } from "vitest";
import { createBailianSpeechClient } from "./bailian-speech.js";
import { SpeechParameterError } from "./media-speech.js";

const request = {
  model: "MiniMax/speech-2.8-hd",
  input: "Test",
  voice: "male-qn-jingying",
  response_format: "wav" as const,
  speed: 1.1,
  sample_rate: 32000,
};
const success = {
  output: {
    base_resp: { status_code: 0 },
    data: { audio: "01abcd", status: 2 },
    extra_info: { audio_length: 30, usage_characters: 4 },
  },
  usage: { characters: 4 },
};
function harness(reply: unknown = success) {
  const sent: Request[] = [];
  let sockets = 0;
  const client = createBailianSpeechClient(
    {
      config: { baseUrl: "https://example.test/api/v1", apiKey: "test" },
      fetch: async (input, init) => {
        sent.push(new Request(input, init));
        return Response.json(reply);
      },
    },
    {
      url: "wss://example.test/inference",
      connect: async () => {
        sockets++;
        throw new Error("wrong transport");
      },
    },
  );
  return { client, sent, sockets: () => sockets };
}

describe("DashScope MiniMax synthesis", () => {
  it.each([
    "male-qn-jingying",
    "Chinese (Mandarin)_Warm_Bestie",
  ])("sends the system voice %s once with native usage", async (voice) => {
    const { client, sent, sockets } = harness();
    const result = await client.ttsSpeech({ ...request, voice });
    expect(sockets()).toBe(0);
    expect(sent).toHaveLength(1);
    const post = sent[0]!;
    expect(post.url).toBe(
      "https://example.test/api/v1/services/aigc/multimodal-generation/generation",
    );
    expect(post.headers.get("authorization")).toBe("Bearer test");
    expect(await post.json()).toEqual({
      model: request.model,
      input: {
        text: "Test",
        voice_setting: { voice_id: voice, speed: 1.1 },
        audio_setting: { sample_rate: 32000, format: "wav", channel: 1 },
        output_format: "hex",
      },
    });
    expect(result).toMatchObject({
      contentType: "audio/wav",
      audio: new Uint8Array([1, 171, 205]),
      usage: { usage_characters: 4 },
    });
  });
  it.each([
    { voice: "custom" },
    { timestamps: "word" },
    { stream: true },
    { response_format: "opus" },
    { sample_rate: 48000 },
    { input: "x".repeat(10000) },
  ])("declines unsupported input before dispatch", async (params) => {
    const { client, sent, sockets } = harness();
    await expect(client.ttsSpeech({ ...request, ...params })).rejects.toBeInstanceOf(
      SpeechParameterError,
    );
    expect([sent.length, sockets()]).toEqual([0, 0]);
  });
  it("never opens a Qwen session for MiniMax", async () => {
    const { client, sent, sockets } = harness();
    await expect(client.openSpeechSession(request)).rejects.toBeInstanceOf(SpeechParameterError);
    expect([sent.length, sockets()]).toEqual([0, 0]);
  });
  it.each([
    { output: { base_resp: { status_code: 1001 } } },
    { ...success, output: { ...success.output, data: { audio: "zz", status: 2 } } },
    { ...success, output: { ...success.output, data: { audio: "abcd", status: 1 } } },
  ])("does not retry an uncertain synthesis", async (reply) => {
    const { client, sent, sockets } = harness(reply);
    await expect(client.ttsSpeech(request)).rejects.toMatchObject({ outcome: "unknown" });
    expect([sent.length, sockets()]).toEqual([1, 0]);
  });
});
