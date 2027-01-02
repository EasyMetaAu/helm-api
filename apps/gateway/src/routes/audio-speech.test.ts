import { createMiniMaxSpeechClient, MediaHttpError, UpstreamError } from "@helm/core";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { AppEnv } from "../app.js";
import { type AudioSpeechRouteDeps, registerAudioSpeechRoute } from "./audio-speech.js";

const body = { model: "speech-fast", input: "Hello", voice: "voice" };
function setup(caps: Record<string, unknown> = {}) {
  const speech = vi.fn().mockResolvedValue({
    audio: new Uint8Array([1, 2]),
    contentType: "audio/mpeg",
    usage: { usage_characters: 5, usage_voice_count: 1 },
  });
  const release = vi.fn();
  const identity = { keyId: "k", accountId: "a", caps };
  const resolve = vi.fn().mockReturnValue({
    client: { ttsSpeech: speech },
    model: "speech-2.8-hd",
    alias: "minimax/speech",
    lane: "speech-fast",
    customModel: false,
  });
  const deps: AudioSpeechRouteDeps = {
    auth: { resolve: async (k) => (k === "key" ? identity : null) },
    resolve,
    concurrencyGate: { acquire: async () => ({ ok: true, release }) },
  };
  const app = new Hono<AppEnv>();
  registerAudioSpeechRoute(app, deps);
  const call = (data = body, auth = "Bearer key") =>
    app.request("/v1/audio/speech", {
      method: "POST",
      headers: { Authorization: auth },
      body: JSON.stringify(data),
    });
  return { call, speech, release, resolve, identity, deps };
}
describe("audio speech route", () => {
  it.each([
    undefined,
    24000,
  ])("uses the selected provider default only when sample_rate is omitted (%s)", async (sampleRate) => {
    const x = setup();
    x.resolve.mockReturnValue({ ...x.resolve(), defaultSampleRate: 22050 });
    const result = await x.call({
      ...body,
      ...(sampleRate === undefined ? {} : { sample_rate: sampleRate }),
    });
    expect(result.status).toBe(200);
    expect(x.speech.mock.calls[0]?.[0].sample_rate).toBe(sampleRate ?? 22050);
  });
  it("keeps the existing sample rate when no provider default is supplied", async () => {
    const x = setup();
    expect((await x.call()).status).toBe(200);
    expect(x.speech.mock.calls[0]?.[0].sample_rate).toBe(32000);
  });
  it("preserves successful paid audio when accounting fails", async () => {
    const x = setup();
    x.deps.record = async () => {
      throw new Error("telemetry unavailable");
    };
    const response = await x.call();
    expect(response.status).toBe(200);
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([1, 2]);
    expect(x.speech).toHaveBeenCalledTimes(1);
    expect(x.release).toHaveBeenCalledTimes(1);
  });
  it("resolves lane with identity and invokes wire model", async () => {
    const x = setup();
    const result = await x.call();
    expect(result.status).toBe(200);
    expect([...new Uint8Array(await result.arrayBuffer())]).toEqual([1, 2]);
    expect(x.resolve).toHaveBeenCalledWith("speech-fast", x.identity, "voice", "mp3");
    expect(x.speech.mock.calls[0]?.[0].model).toBe("speech-2.8-hd");
    expect(x.release).toHaveBeenCalledTimes(1);
  });
  it.each([
    { budget: { spendUsd: 1 } },
    { budget: { weeklyAnchor: "2026-11-08T16:00:00Z", tokens: 100 } },
    { allowedLanes: [] },
    { blockedModels: ["MINIMAX/*"] },
  ])("rejects key restrictions before paid work", async (caps) => {
    const x = setup(caps);
    expect((await x.call()).status).toBeGreaterThanOrEqual(400);
    expect(x.speech).not.toHaveBeenCalled();
  });
  it("rejects client policy and concrete-model overrides", async () => {
    const policy = setup({ clientPolicy: { allowed_clients: ["codex_app"] } });
    expect((await policy.call()).status).toBe(403);
    const custom = setup();
    custom.resolve.mockReturnValue({ ...custom.resolve(), customModel: true });
    expect((await custom.call()).status).toBe(403);
    expect(custom.speech).not.toHaveBeenCalled();
  });
  it("releases an unconsumed HTTP stream on lease abort", async () => {
    const x = setup();
    const controller = new AbortController();
    x.deps.concurrencyGate = {
      acquire: async () => ({ ok: true, release: x.release, signal: controller.signal }),
    };
    x.resolve.mockReturnValue({
      ...x.resolve(),
      client: {
        ttsSpeech: x.speech,
        async *streamSpeech() {
          yield { type: "audio", sequence: 0, audio: new Uint8Array([1]) };
          yield { type: "completed", sequence: 1 };
        },
      },
    });
    const response = await x.call({ ...body, stream: true } as typeof body);
    expect(response.status).toBe(200);
    expect(x.release).not.toHaveBeenCalled();
    controller.abort();
    await new Promise((r) => setTimeout(r, 0));
    expect(x.release).toHaveBeenCalledTimes(1);
    await expect(response.body?.cancel()).rejects.toThrow("aborted");
    expect(x.release).toHaveBeenCalledTimes(1);
  });
  it("does not call upstream when the acquired lease is already aborted", async () => {
    const x = setup();
    const controller = new AbortController();
    controller.abort();
    x.deps.concurrencyGate = {
      acquire: async () => ({ ok: true, signal: controller.signal, release: x.release }),
    };
    expect((await x.call()).status).toBe(499);
    expect(x.speech).not.toHaveBeenCalled();
    expect(x.release).toHaveBeenCalledTimes(1);
  });
  it("holds a streaming lease through audio and records usage at completion", async () => {
    const x = setup();
    const record = vi.fn();
    x.deps.record = record;
    x.resolve.mockReturnValue({
      ...x.resolve(),
      client: {
        ttsSpeech: x.speech,
        async *streamSpeech() {
          yield { type: "audio", sequence: 0, audio: new Uint8Array([1]) };
          yield {
            type: "usage",
            sequence: 1,
            usage: { usage_characters: 5, usage_voice_count: 1 },
          };
          yield { type: "completed", sequence: 2 };
        },
      },
    });
    const response = await x.call({ ...body, stream: true } as typeof body);
    expect(x.release).not.toHaveBeenCalled();
    expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([1]);
    expect(x.release).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "completed",
        usage: { usage_characters: 5, usage_voice_count: 1 },
      }),
    );
  });
  it("requires authentication and rejects unsupported parameters", async () => {
    const x = setup();
    expect((await x.call(body, "bad")).status).toBe(401);
    expect((await x.call({ ...body, instructions: "unsupported" } as typeof body)).status).toBe(
      400,
    );
    expect(x.speech).not.toHaveBeenCalled();
  });
});

describe("structured speech response", () => {
  it("returns audio and actual alignment only when JSON is requested", async () => {
    const x = setup();
    x.speech.mockResolvedValueOnce({
      audio: new Uint8Array([1, 2]),
      contentType: "audio/mpeg",
      usage: { usage_characters: 5, usage_voice_count: 1 },
      timestamps: [{ text: "Hello", startMs: 10, endMs: 200 }],
    } as never);
    const response = await x.call({
      ...body,
      output: "json",
      timestamps: "sentence",
    } as typeof body);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      audio: "AQI=",
      contentType: "audio/mpeg",
      timestamps: [{ text: "Hello", startMs: 10, endMs: 200 }],
    });
  });
  it("rejects timestamp requests on binary responses before paid generation", async () => {
    const x = setup();
    expect((await x.call({ ...body, timestamps: "word" } as typeof body)).status).toBe(422);
    expect(x.speech).not.toHaveBeenCalled();
  });
});

describe("speech spend reservation", () => {
  it("reserves before generation and returns durable accounting reference", async () => {
    const x = setup({ budget: { spendUsd: 1 } });
    const reserved = {
      id: "op",
      keyId: "k",
      alias: "minimax/speech",
      providerModel: "speech-2.8-hd",
      state: "reserved",
      reservedUsd: 0.1,
      costUsd: null,
      capacity: 1,
      windowMs: 86400000,
      admittedAtMs: 0,
      anchorMs: null,
      usage: null,
    } as const;
    const reserve = vi.fn(async () => reserved);
    const settle = vi.fn(async () => ({ ...reserved, state: "settled" as const, costUsd: 0.01 }));
    x.deps.accounting = { reserve, settle, get: async () => null };
    x.deps.budgetGate = {
      check: async () => ({
        overBudget: false,
        limitedBy: null,
        behavior: "reject",
        degradeLane: null,
      }),
    };
    const response = await x.call({ ...body, output: "json" } as typeof body);
    expect(response.status).toBe(200);
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledTimes(1);
    expect(reserve.mock.invocationCallOrder[0]).toBeLessThan(
      x.speech.mock.invocationCallOrder[0] ?? 0,
    );
    expect(await response.json()).toMatchObject({
      accounting: { operationId: "op", state: "settled", costUsd: 0.01 },
    });
  });
  it("does not send paid work when reservation fails", async () => {
    const x = setup();
    x.deps.accounting = {
      reserve: async () => {
        throw new Error("store unavailable");
      },
      settle: async () => null,
      get: async () => null,
    };
    expect((await x.call()).status).toBeGreaterThanOrEqual(500);
    expect(x.speech).not.toHaveBeenCalled();
  });
});

it("records actual upstream speech error details", async () => {
  const x = setup();
  x.deps.record = vi.fn();
  x.speech.mockRejectedValue(
    new UpstreamError(
      "upstream_error",
      "speech rejected",
      { error: { message: "voice missing", code: "invalid_voice" } },
      422,
    ),
  );
  const response = await x.call();
  expect(((await response.json()) as { error: { message: string } }).error.message).toContain(
    "voice missing",
  );
  expect(x.deps.record).toHaveBeenCalledWith(
    expect.objectContaining({
      status: "error",
      errorDetail: expect.objectContaining({
        upstream_status: 422,
        provider_raw: { error: { message: "voice missing", code: "invalid_voice" } },
      }),
    }),
  );
});

describe("replayable speech", () => {
  const operation_id = "tts_12345678-1234-4234-8234-123456789abc";
  const request = { ...body, operation_id, output: "json" };
  async function harness() {
    const x = setup();
    const { createSpeechResults } = await import("./speech-results.js");
    const rows = new Map<string, import("./responses.js").ResponsesRegistryRecord>();
    x.deps.speechResults = createSpeechResults(
      {
        putIfAbsent(row) {
          if (rows.has(row.responseId)) return false;
          rows.set(row.responseId, row);
          return true;
        },
        get(id) {
          return rows.get(id) ?? null;
        },
      },
      Buffer.alloc(32, 1),
    );
    const spends = new Map<string, import("@helm/shared").MediaSpendRecord>();
    x.deps.accounting = {
      async reserve({ id, keyId, alias, model }) {
        if (spends.has(id)) throw Error("duplicate");
        const row = {
          id,
          keyId,
          alias,
          providerModel: model,
          state: "reserved" as const,
          reservedUsd: 0,
          costUsd: null,
          capacity: null,
          windowMs: 10000,
          admittedAtMs: 1,
          anchorMs: null,
          usage: null,
        };
        spends.set(id, row);
        return row;
      },
      async settle(row) {
        const done = { ...row, state: "settled" as const };
        spends.set(row.id, done);
        return done;
      },
      async get(id, key) {
        const r = spends.get(id);
        return r?.keyId === key ? r : null;
      },
    };
    return { ...x, rows, spends };
  }
  it.each([
    [2067, undefined, "upstream_rejected"],
    [1000, undefined, "outcome_unknown"],
    [2067, { audio: "ff" }, "outcome_unknown"],
  ] as const)("distinguishes a refused synthesis from an uncertain result (%s, %j)", async (status_code, data, code) => {
    const x = await harness();
    const fetch = vi.fn().mockResolvedValue(Response.json({ base_resp: { status_code }, data }));
    const client = createMiniMaxSpeechClient({
      config: { baseUrl: "https://example.test" },
      fetch,
    });
    x.resolve.mockReturnValue({ ...x.resolve(), client });
    if (!x.deps.accounting) throw Error("missing accounting fixture");
    const settle = vi.spyOn(x.deps.accounting, "settle");
    const result = await x.call(request);
    expect(await result.json()).toMatchObject({ error: { code, operation_id } });
    expect(settle.mock.calls[0]?.[4]).toBe(code === "upstream_rejected");
    expect((await x.call(request)).status).toBe(409);
    expect(fetch).toHaveBeenCalledOnce();
  });
  const activation = {
    code: "InvalidParameter",
    message:
      "The product is not activated, please confirm that you have activated products and try again after activation.",
    request_id: "upstream-request",
  };
  it.each([
    ["MiniMax/speech-2.8-hd", 400, activation, "upstream_rejected"],
    ["MiniMax/speech-2.8-hd", 400, { ...activation, output: {} }, "outcome_unknown"],
    ["MiniMax/speech-2.8-hd", 400, { ...activation, usage: { characters: 1 } }, "outcome_unknown"],
    [
      "MiniMax/speech-2.8-hd",
      400,
      { ...activation, message: "content blocked" },
      "outcome_unknown",
    ],
    ["MiniMax/speech-2.8-hd", 500, activation, "outcome_unknown"],
    ["speech-2.8-hd", 400, activation, "outcome_unknown"],
  ] as const)("classifies only a confirmed DashScope product refusal (%s, %i, %j)", async (model, status, raw, expected) => {
    const x = await harness();
    x.resolve.mockReturnValue({ ...x.resolve(), model });
    x.speech.mockRejectedValue(
      new MediaHttpError(
        status === 400 ? "rejected" : "unknown",
        "upstream_error",
        "refusal",
        raw,
        status,
      ),
    );
    expect(await (await x.call(request)).json()).toMatchObject({
      error: { code: expected, operation_id },
    });
    expect((await x.call(request)).status).toBe(409);
    expect(x.speech).toHaveBeenCalledOnce();
  });
  it.each([
    ["rejected", "forbidden", "resource volc.seedtts3.default not granted", "upstream_rejected"],
    ["unknown", "forbidden", "resource volc.seedtts3.default not granted", "outcome_unknown"],
    ["rejected", "safety", "content blocked", "outcome_unknown"],
  ] as const)("only allows fallback for a confirmed missing speech grant (%s, %s)", async (outcome, code, message, expected) => {
    const x = await harness();
    x.resolve.mockReturnValue({ ...x.resolve(), model: "doubao-seed-tts-3.0" });
    x.speech.mockRejectedValue(
      new MediaHttpError(outcome, "upstream_error", "refusal", { error: { code, message } }, 403),
    );
    expect(await (await x.call(request)).json()).toMatchObject({
      error: { code: expected, operation_id },
    });
    expect(x.speech).toHaveBeenCalledOnce();
  });
  it("replays only identical authorized audio without another spend", async () => {
    const x = await harness();
    const first = await x.call(request);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      audio: "AQI=",
      accounting: { operationId: operation_id },
    });
    expect(JSON.stringify([...x.rows.values()])).not.toContain("AQI=");
    expect(await (await x.call(request)).json()).toMatchObject({
      audio: "AQI=",
      accounting: { operationId: operation_id },
    });
    expect((await x.call({ ...request, input: "different" })).status).toBe(409);
    x.identity.caps.blockedModels = ["speech-fast"];
    expect((await x.call(request)).status).toBe(403);
    delete x.identity.caps.blockedModels;
    x.rows.clear();
    expect((await x.call(request)).status).toBe(409);
    expect(x.speech).toHaveBeenCalledTimes(1);
    x.identity.keyId = "other";
    expect((await x.call(request)).status).toBe(200);
    expect(x.spends.size).toBe(2);
  });
  it("serializes racing sends and fails closed if results are disabled", async () => {
    const x = await harness();
    const responses = await Promise.all([x.call(request), x.call(request)]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(x.speech).toHaveBeenCalledTimes(1);
    expect((await setup().call(request)).status).toBe(503);
    expect((await x.call({ ...request, operation_id: "bad" } as typeof body)).status).toBe(400);
  });
});
