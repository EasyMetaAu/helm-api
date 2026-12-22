import { once } from "node:events";
import { createServer } from "node:http";
import { createKeyedSemaphore, loadConfig, loadRuntimeCatalog } from "@helm/core";
import { afterEach, expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import { bailianRealtimeTarget, createBailianRealtime } from "./bailian-realtime.js";
import { type ConcurrencyGatePort, createConcurrencyGate } from "./middleware/concurrency.js";
import { createRealtimeCallRegistry } from "./realtime-call-registry.js";
import { installRealtimeWebSocketBridge, isRealtimeWebSocketPath } from "./realtime-websocket.js";
import type { MessagesIdentity } from "./routes/messages.js";
import { markServingAccount } from "./runtime/serving-account.js";

const model = "qwen-audio-3.1-realtime-flash";
const alias = `bailian/${model}`;
const path = `/v1/realtime?model=${model}`;
const priceCard = loadRuntimeCatalog({ configDir: "config" }).get(alias)?.pricing.media;
if (!priceCard) throw Error("missing realtime card");
const card = priceCard;
const budget = {
  requests: 1,
  tokens: null,
  spendUsd: null,
  windowSeconds: 60,
  behavior: "reject" as const,
  degradeLane: null,
};
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

it("registers the native model and derives the secure URL from the configured account", async () => {
  expect(isRealtimeWebSocketPath(path)).toBe(true);
  const provider = loadConfig({ configDir: "config", env: {} }).providers.find(
    (p) => p.name === "bailian",
  );
  expect(provider?.models).toContainEqual(
    expect.objectContaining({ alias, provider_model: model }),
  );
  const target = bailianRealtimeTarget(
    "https://workspace.cn-beijing.maas.aliyuncs.com/api/v1",
    "provider-test",
  );
  expect(target.url).toBe(
    `wss://workspace.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model=${model}`,
  );
  expect(await target.headers()).toEqual({ Authorization: "Bearer provider-test" });
});

function fixture(
  caps: MessagesIdentity["caps"] = {},
  url = "ws://127.0.0.1:1",
  gate?: ConcurrencyGatePort,
  requested = model,
) {
  const release = vi.fn();
  const record = vi.fn(async () => {});
  const lease = new AbortController();
  const resolve = vi.fn(async () => ({
    alias: "bailian/" + requested,
    pricing:
      requested !== model
        ? loadRuntimeCatalog({ configDir: "config" }).get("bailian/" + requested)?.pricing.media
        : { ...card, billing: { usdPerCurrencyUnit: 0.15 } },
    connect: async () => {
      markServingAccount("pool", "owner-id", [alias]);
      return {
        ...bailianRealtimeTarget("https://example.com/api/v1", "provider-test"),
        url,
      };
    },
  }));
  const reserve = vi.fn(async () => true);
  const rate = vi.fn(async () => true);
  const prepare = createBailianRealtime({
    authenticate: async (key) =>
      key === "helm-test"
        ? { keyId: "owner", accountId: "test", caps: { allowCustomModel: true, ...caps } }
        : null,
    resolve,
    rate,
    reserve,
    concurrencyGate: gate ?? { acquire: async () => ({ ok: true, release, signal: lease.signal }) },
    defaultTpm: () => 0,
    record,
    onFailure: () => {
      throw Error("unexpected failure");
    },
  });
  return { prepare, release, record, resolve, lease, reserve, rate };
}

it.each([
  [{ allowCustomModel: false }, 403],
  [{ allowedLanes: ["balanced"] }, 403],
  [{ blockedModels: ["bailian/*"] }, 403],
  [{ blockedModels: [model] }, 403],
  [{ budget: { ...budget, tokens: 100 } }, 422],
  [{ budget: { ...budget, spendUsd: 1, weeklyAnchor: "2026-12-14T00:00:00Z" } }, 422],
  [{ rateLimit: { rpm: null, tpm: 1 } }, 422],
] satisfies [
  MessagesIdentity["caps"],
  number,
][])("rejects restricted keys before opening a socket (%j)", async (caps, status) => {
  const { prepare, reserve } = fixture({ ...caps });
  expect(await prepare("helm-test", undefined, new AbortController().signal)).toMatchObject({
    status,
  });
  expect(reserve).not.toHaveBeenCalled();
});

it("checks RPM and reserves one request, releasing the lease on rejection", async () => {
  const { prepare, rate, reserve, release } = fixture({ budget });
  rate.mockResolvedValueOnce(false);
  reserve.mockResolvedValueOnce(false);
  const signal = new AbortController().signal;
  expect(await prepare("helm-test", undefined, signal)).toMatchObject({ status: 429 });
  expect(await prepare("helm-test", undefined, signal)).toMatchObject({ status: 429 });
  expect(reserve).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledTimes(1);
});

async function listen() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("missing address");
  return { server, url: `ws://127.0.0.1:${address.port}` };
}

it("relays native events privately, isolates the ticket path, counts multiple turns and closes on lease loss", async () => {
  const upstream = await listen();
  const mock = new WebSocketServer({ server: upstream.server });
  cleanup.push(() => new Promise<void>((resolve) => mock.close(() => resolve())));
  const peer = once(mock, "connection");
  mock.on("connection", (ws) => ws.send('{"type":"session.created"}'));
  const { prepare, record, lease, release, reserve } = fixture({ budget }, upstream.url);
  const gateway = await listen();
  const registry = createRealtimeCallRegistry();
  registry.put("ticket", "owner", { url: upstream.url, headers: async () => ({}) });
  const bridge = installRealtimeWebSocketBridge({
    server: gateway.server,
    registry,
    resolveKey: async () => null,
    prepareBailian: prepare,
  });
  cleanup.push(() => bridge.close());
  const connect = (suffix = "", key = "helm-test") =>
    new WebSocket(gateway.url + path + suffix, {
      headers: {
        Authorization: `Bearer ${key}`,
        "X-DashScope-WorkSpace": "injected",
        "User-Agent": "Cline/3.35.0",
      },
    });
  for (const [suffix, key, status] of [
    ["", "wrong", 401],
    ["&call_id=ticket", "helm-test", 400],
    ["&model=other", "helm-test", 400],
  ] as const) {
    const [, res] = await once(connect(suffix, key), "unexpected-response");
    expect(res.statusCode).toBe(status);
    res.resume();
  }
  expect(registry.size).toBe(1);
  const client = connect();
  const first = once(client, "message");
  const [socket, req] = await peer;
  expect(req.headers.authorization).toBe("Bearer provider-test");
  expect(req.headers["x-dashscope-workspace"]).toBeUndefined();
  expect(JSON.parse((await first)[0].toString()).type).toBe("session.created");
  for (const event of [
    {
      type: "session.update",
      session: {
        turn_detection: { type: "smart_turn_v2" },
        max_history_turns: 5,
        enable_speech_emotion: true,
      },
    },
    { type: "input_audio_buffer.append", audio: "AQABAA==" },
    { type: "response.cancel" },
  ]) {
    const next = once(socket, "message");
    client.send(JSON.stringify(event));
    expect(JSON.parse((await next)[0].toString())).toEqual(event);
  }
  for (const event of [
    { type: "session.updated" },
    { type: "input_audio_buffer.speech_started" },
    { type: "input_audio_buffer.speech_stopped" },
    { type: "conversation.item.input_audio_transcription.completed", transcript: "private-text" },
    { type: "response.created" },
    { type: "response.audio.delta", delta: "AQABAA==" },
    { type: "response.audio_transcript.delta", delta: "private-text" },
    { type: "response.audio_transcript.done", transcript: "private-text" },
    ...["completed", "cancelled"].map((status) => ({
      type: "response.done",
      response: { status, usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 } },
    })),
    { type: "error", error: { message: "private-text" } },
  ]) {
    const next = once(client, "message");
    socket.send(JSON.stringify(event));
    expect(JSON.parse((await next)[0].toString())).toEqual(event);
  }
  expect(release).not.toHaveBeenCalled();
  const closed = once(client, "close");
  lease.abort();
  await closed;
  await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
  expect(reserve).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({
      keyId: "owner",
      clientKind: "cline",
      servingAccount: expect.objectContaining({ account: "owner-id" }),
      usage: { input_tokens: 20, output_tokens: 6, total_tokens: 26 },
      failed: true,
    }),
  );
  expect(JSON.stringify(record.mock.calls)).not.toMatch(
    /private-text|AQABAA|helm-test|provider-test/,
  );
});

it("holds the local key slot for the entire call, even beyond the five-minute HTTP watchdog", async () => {
  vi.useFakeTimers();
  try {
    const semaphore = createKeyedSemaphore();
    const gate = createConcurrencyGate({
      semaphore,
      getConfig: () => ({ enabled: true, minSize: 0, multiplier: 0, waitTimeoutMs: 100 }),
    });
    const { prepare } = fixture({ concurrencyLimit: 1 }, undefined, gate);
    const call = () => prepare("helm-test", undefined, new AbortController().signal);
    const first = await call();
    if ("status" in first) throw Error(first.message);
    await vi.advanceTimersByTimeAsync(301000);
    expect(semaphore.inFlight("owner")).toBe(1);
    expect(await call()).toMatchObject({ status: 429 });
    first.finish(false);
    expect(semaphore.inFlight("owner")).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("counts abnormal upstream closes as failures and strips credentials from errors", async () => {
  const upstream = await listen();
  const mock = new WebSocketServer({ server: upstream.server });
  cleanup.push(() => new Promise<void>((resolve) => mock.close(() => resolve())));
  let first = true;
  mock.on("connection", (socket) =>
    socket.once("message", () => {
      if (first) {
        first = false;
        socket.send(
          JSON.stringify({ type: "error", error: { message: "rejected provider-test" } }),
        );
        socket.close(1000);
      } else socket.close(1008, "provider-test");
    }),
  );
  const { prepare, record, release } = fixture({}, upstream.url);
  const gateway = await listen();
  const bridge = installRealtimeWebSocketBridge({
    server: gateway.server,
    registry: createRealtimeCallRegistry(),
    resolveKey: async () => null,
    prepareBailian: prepare,
  });
  cleanup.push(() => bridge.close());
  const connect = () => {
    const ws = new WebSocket(gateway.url + path, {
      headers: { Authorization: "Bearer helm-test" },
    });
    ws.on("open", () => ws.send('{"type":"session.update","session":{}}'));
    return ws;
  };
  const client = connect();
  const done = once(client, "close");
  const [message] = await once(client, "message");
  await done;
  const [code, reason] = await once(connect(), "close");
  expect(code).toBe(1008);
  expect(reason.toString()).toBe("");
  expect(release).toHaveBeenCalledTimes(2);
  expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ failed: true }));
  expect(message.toString()).not.toContain("provider-test");
});

it("prices text and audio independently across turns and never treats missing modality data as free", async () => {
  const { prepare, record } = fixture();
  const start = async () => {
    const session = await prepare("helm-test", undefined, new AbortController().signal);
    if ("status" in session) throw Error(session.message);
    return session;
  };
  const counted = await start();
  const done = (usage: unknown) =>
    JSON.stringify({ type: "response.done", response: { status: "completed", usage } });
  const usage = {
    input_tokens: 336,
    output_tokens: 41,
    input_tokens_details: { text_tokens: 228, audio_tokens: 108 },
    output_tokens_details: { text_tokens: 9, audio_tokens: 32 },
  };
  counted.observe(done(usage), true);
  counted.observe(done(usage), true);
  counted.finish(false);
  const amount = (2 * (228 * 1.5 + 108 * 6 + 9 * 4.5 + 32 * 12)) / 1e6;
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({
      mediaCost: expect.objectContaining({
        currency: "CNY",
        amount: expect.closeTo(amount, 12),
        cost_usd: expect.closeTo(amount * 0.15, 12),
      }),
    }),
  );
  const missing = await start();
  missing.observe(done(usage), true);
  missing.observe(done({ ...usage, output_tokens: 42 }), true);
  missing.finish(false);
  expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ mediaCost: null }));
});

it("prices only observed OpenAI sideband usage including cached audio and image tokens", async () => {
  const { createRealtimeMeter } = await import("./realtime-meter.js");
  const usage = {
    input_tokens: 60,
    output_tokens: 12,
    input_token_details: {
      text_tokens: 10,
      audio_tokens: 30,
      image_tokens: 20,
      cached_tokens: 6,
      cached_tokens_details: { text_tokens: 1, audio_tokens: 2, image_tokens: 3 },
    },
    output_token_details: { text_tokens: 5, audio_tokens: 7 },
  };
  const catalog = loadRuntimeCatalog({ configDir: "config" });
  for (const prefix of ["openai", "openai-codex"])
    for (const model of ["gpt-realtime", "gpt-realtime-1.5"]) {
      const meter = createRealtimeMeter(model, catalog.get(prefix + "/" + model)?.pricing.media);
      meter.observe(usage);
      expect(meter.result().mediaCost?.cost_usd).toBeCloseTo(
        (9 * 4 + 28 * 32 + 17 * 5 + 3 * 0.4 + 3 * 0.5 + 5 * 16 + 7 * 64) / 1e6,
        12,
      );
      meter.observe({
        ...usage,
        input_token_details: { ...usage.input_token_details, cached_tokens: 7 },
      });
      expect(meter.result().mediaCost).toBeNull();
    }
});

it("routes one manual turn to native ASR, rejects generation and meters only PCM seconds", async () => {
  const asr = "qwen3-asr-flash-realtime";
  const target = bailianRealtimeTarget(
    "https://workspace.cn-beijing.maas.aliyuncs.com/api/v1",
    "test",
    undefined,
    asr,
  );
  expect(new URL(target.url).searchParams.get("model")).toBe(asr);
  const { prepare, record } = fixture({}, undefined, undefined, asr);
  const session = await prepare("helm-test", undefined, new AbortController().signal, asr);
  if ("status" in session) throw Error(session.message);
  const send = (type: string, fields: object = {}, up = false) =>
    session.observe(JSON.stringify({ event_id: "id", type, ...fields }), up);
  const update = {
    turn_detection: null,
    input_audio_format: "pcm",
    sample_rate: 16000,
    input_audio_transcription: { language: "en" },
  };
  expect(send("input_audio_buffer.commit")).toBe(false);
  expect(
    send("session.update", { session: { ...update, turn_detection: { type: "smart_turn_v2" } } }),
  ).toBe(false);
  expect(send("session.update", { session: update })).toBe(true);
  expect(send("response.create")).toBe(false);
  expect(send("input_audio_buffer.append", { audio: "bad" })).toBe(false);
  expect(send("input_audio_buffer.append", { audio: Buffer.alloc(3200).toString("base64") })).toBe(
    true,
  );
  expect(send("input_audio_buffer.commit")).toBe(true);
  expect(send("input_audio_buffer.commit")).toBe(false);
  expect(send("session.finish")).toBe(true);
  expect(send("response.audio.delta", {}, true)).toBe(false);
  expect(
    send("conversation.item.input_audio_transcription.text", { text: "demo", stash: "!" }, true),
  ).toBe(true);
  expect(
    send("conversation.item.input_audio_transcription.completed", { transcript: "demo!" }, true),
  ).toBe(true);
  expect(send("session.finished", {}, true)).toBe(true);
  session.finish(false);
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({
      alias: "bailian/" + asr,
      mediaCost: expect.objectContaining({ amount: expect.closeTo(0.000033, 12) }),
    }),
  );
  expect(JSON.stringify(record.mock.calls)).not.toContain("demo");
  const blocked = fixture({ blockedModels: [asr] }).prepare;
  expect(await blocked("helm-test", undefined, new AbortController().signal, asr)).toMatchObject({
    status: 403,
  });
});

it("lets server VAD segment while held and flushes with session.finish without client commit", async () => {
  const model = "qwen3-asr-flash-realtime";
  const { prepare } = fixture({}, undefined, undefined, model);
  const session = await prepare("helm-test", undefined, new AbortController().signal, model);
  if ("status" in session) throw Error(session.message);
  const send = (type: string, fields: object = {}, up = false) =>
    session.observe(JSON.stringify({ event_id: "id", type, ...fields }), up);
  expect(
    send("session.update", {
      session: {
        turn_detection: { type: "server_vad", threshold: 0, silence_duration_ms: 800 },
        input_audio_format: "pcm",
        sample_rate: 16000,
      },
    }),
  ).toBe(true);
  for (let i = 0; i < 2; i++) {
    expect(send("input_audio_buffer.append", { audio: "AAA=" })).toBe(true);
    expect(
      send(
        "conversation.item.input_audio_transcription.text",
        { text: "sample", stash: "!" },
        true,
      ),
    ).toBe(true);
    expect(
      send(
        "conversation.item.input_audio_transcription.completed",
        { transcript: "sample!" },
        true,
      ),
    ).toBe(true);
  }
  expect(send("input_audio_buffer.commit")).toBe(false);
  expect(send("session.finish")).toBe(true);
  expect(send("input_audio_buffer.append", { audio: "AAA=" })).toBe(false);
  expect(send("session.finished", {}, true)).toBe(true);
  session.finish(false);
});
