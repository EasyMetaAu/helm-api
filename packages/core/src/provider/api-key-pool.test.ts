import { describe, expect, it } from "vitest";
import { encryptSecret } from "../store/crypto/token-cipher.js";
import type { ConfigStore } from "../store/ports.js";
import { ApiKeyAccounts, createApiKeyPoolClient } from "./api-key-pool.js";
import { AudioTranscriptionError } from "./audio-transcription.js";
import { guardPreOutputFailure, preOutputClassifierFor } from "./failover-guard.js";
import { type ProviderClient, UpstreamError } from "./openai.js";

function memoryStore() {
  const data = new Map<string, string>();
  const store: ConfigStore = {
    get: async (key) => data.get(key) ?? null,
    set: async (key, value) => {
      data.set(key, value);
    },
    compareAndSet: async (key, expected, value) => {
      if ((data.get(key) ?? null) !== expected) return false;
      data.set(key, value);
      return true;
    },
  };
  return { store, data };
}
const KEY = Buffer.alloc(32, 7);
const REQ = { model: "m", messages: [] };
function client(call: () => Promise<Record<string, unknown>>): ProviderClient {
  return {
    chatCompletion: call,
    async *chatCompletionStream() {
      yield `data: ${JSON.stringify(await call())}\n\n`;
    },
  };
}
async function setup(count = 2) {
  const { store, data } = memoryStore();
  let clock = Date.parse("2026-10-29T00:00:00Z");
  const accounts = new ApiKeyAccounts({
    store,
    encKey: KEY,
    poolId: "openai",
    timezone: "Asia/Shanghai",
    now: () => clock,
  });
  await accounts.add(
    Array.from({ length: count }, (_, i) => ({ name: `account-${i}`, key: `sk-proj-test-${i}` })),
  );
  return {
    accounts,
    store,
    data,
    now: () => clock,
    setTime: (value: number) => {
      clock = value;
    },
  };
}

describe("API key accounts and pool", () => {
  it("reuses an eligible OpenAI account for each transcription without replaying an unknown result", async () => {
    const { accounts } = await setup(3);
    await accounts.update(accounts.entries()[0]!.id, { models: ["other-model"] });
    const attempted: string[] = [];
    const model = "gpt-transcribe";
    const pool = createApiKeyPoolClient({
      accounts,
      models: [model],
      protocol: "openai_chat",
      createClient: (key) => ({
        ...client(async () => ({})),
        mediaOnly: true,
        async transcribe(request) {
          expect(request.model).toBe(model);
          attempted.push(key);
          if (attempted.length === 1) throw new AudioTranscriptionError("outcome_unknown");
          return { text: "A public example.", usage: { type: "duration", seconds: 1 } };
        },
      }),
    });
    const file = new File(["sample"], "sample.wav", { type: "audio/wav" });
    expect(pool.mediaOnly).toBe(true);
    await expect(pool.transcribe!({ model }, file)).rejects.toMatchObject({
      code: "outcome_unknown",
    });
    expect(attempted).toEqual(["sk-proj-test-1"]);
    await expect(pool.transcribe!({ model }, file)).resolves.toMatchObject({
      text: "A public example.",
      usage: { seconds: 1 },
    });
    expect(attempted).toEqual(["sk-proj-test-1", "sk-proj-test-2"]);
    for (const account of accounts.entries())
      await accounts.update(account.id, { models: ["other-model"] });
    await expect(pool.transcribe!({ model }, file)).rejects.toMatchObject({
      code: "provider_unavailable",
    });
    for (const account of accounts.entries()) await accounts.remove(account.id);
    await expect(pool.transcribe!({ model }, file)).rejects.toMatchObject({
      code: "provider_unavailable",
    });
    expect(attempted).toHaveLength(2);
  });

  it("claims a manual test recovery without waiting for quota retry and fences stale results", async () => {
    const { accounts } = await setup(1);
    const a = accounts.entries()[0]!;
    const billing = new UpstreamError(
      "upstream_error",
      "billing",
      { error: { code: "credit_balance_exhausted" } },
      429,
    );
    await accounts.settle((await accounts.acquire(a.id))!, billing);
    const probe = await accounts.acquireTestRecovery(a.id, a.generation, "m");
    expect(probe?.probeId).toBeTruthy();
    await expect(accounts.acquireTestRecovery(a.id, a.generation, "m")).rejects.toThrow(
      "Recovery already in progress",
    );
    await accounts.settle(probe!, billing, "m");
    expect(accounts.entries()[0]!.state).toBe("quota_exhausted");
    const next = await accounts.acquireTestRecovery(a.id, a.generation, "m");
    await accounts.settle(next!, null, "m");
    expect(accounts.entries()[0]).toMatchObject({
      state: "ready",
      nextRetryAt: null,
      reason: null,
    });
    await accounts.settle((await accounts.acquire(a.id))!, billing);
    const stale = await accounts.acquireTestRecovery(a.id, a.generation, "m");
    await accounts.update(a.id, { key: "sk-proj-replacement" });
    await accounts.settle((await accounts.acquire(a.id))!, billing);
    await accounts.settle(stale!, null, "m");
    expect(accounts.entries()[0]!.state).toBe("quota_exhausted");
    const concurrent = await accounts.acquireTestRecovery(
      a.id,
      accounts.entries()[0]!.generation,
      "m",
    );
    await accounts.settle({ ...concurrent!, probeId: null }, billing);
    await accounts.settle(concurrent!, null, "m");
    expect(accounts.entries()[0]!.state).toBe("quota_exhausted");
    await accounts.update(a.id, { enabled: false });
    expect(
      await accounts.acquireTestRecovery(a.id, accounts.entries()[0]!.generation, "m"),
    ).toBeNull();
  });
  it("parks Anthropic credit failures until manual recovery, including after restart", async () => {
    const { store } = memoryStore();
    let now = Date.parse("2026-10-31T23:00:00Z");
    const options = {
      store,
      encKey: KEY,
      poolId: "anthropic-api",
      providerType: "anthropic" as const,
      timezone: "Asia/Shanghai",
      now: () => now,
    };
    const accounts = new ApiKeyAccounts(options);
    await accounts.add([{ name: "Claude", key: "sk-ant-test-key" }]);
    const id = accounts.entries()[0]!.id;
    const failure = new UpstreamError(
      "upstream_error",
      "billing",
      {
        error: {
          type: "invalid_request_error",
          message: "Your credit balance is too low to access the Anthropic API.",
        },
      },
      400,
    );
    await accounts.settle((await accounts.acquire(id))!, failure, "m");
    expect(accounts.entries()[0]).toMatchObject({ state: "quota_exhausted", nextRetryAt: null });
    expect((await accounts.list())[0]?.reasonMessage).toBe(
      "Your credit balance is too low to access the Anthropic API.",
    );
    now += 40 * 86_400_000;
    const restarted = new ApiKeyAccounts(options);
    await restarted.refresh();
    expect((await restarted.list())[0]?.reasonMessage).toBe(
      "Your credit balance is too low to access the Anthropic API.",
    );
    expect(await restarted.acquire(id)).toBeNull();
    await restarted.retry(id);
    const probe = await restarted.acquire(id);
    expect(probe).not.toBeNull();
    await restarted.settle(probe!, failure, "m");
    expect(await restarted.acquire(id)).toBeNull();
    await restarted.retry(id);
    await restarted.settle((await restarted.acquire(id))!, null);
    expect(restarted.entries()[0]!.state).toBe("ready");
    expect((await restarted.list())[0]?.reasonMessage).toBeNull();
  });
  it("rotates away from invalid Anthropic credentials but not bad request content", async () => {
    const { store } = memoryStore();
    const accounts = new ApiKeyAccounts({
      store,
      encKey: KEY,
      poolId: "anthropic-api",
      providerType: "anthropic",
      timezone: "Asia/Shanghai",
    });
    await accounts.add([
      { name: "first", key: "sk-ant-first-test" },
      { name: "second", key: "sk-ant-second-test" },
    ]);
    await accounts.update(accounts.entries()[0]!.id, { priority: 0 });
    const pool = createApiKeyPoolClient({
      accounts,
      strategy: "manual_priority",
      models: ["m"],
      protocol: "anthropic_messages",
      createClient: (key) =>
        client(async () => {
          if (key.includes("first"))
            throw new UpstreamError(
              "upstream_error",
              "auth",
              { error: { type: "authentication_error" } },
              401,
            );
          return { ok: true };
        }),
    });
    expect(await pool.chatCompletion(REQ)).toEqual({ ok: true });
    expect(accounts.entries()[0]!.state).toBe("invalid");
    const second = accounts.entries()[1]!;
    await accounts.settle(
      (await accounts.acquire(second.id))!,
      new UpstreamError(
        "upstream_error",
        "bad prompt",
        { error: { type: "invalid_request_error", message: "prompt is too long" } },
        400,
      ),
      "m",
    );
    expect(accounts.entries()[1]!.state).toBe("ready");
  });
  it.each([
    false,
    true,
  ])("only retries Anthropic SSE billing errors before output (partial=%s)", async (partial) => {
    const { store } = memoryStore();
    const accounts = new ApiKeyAccounts({
      store,
      encKey: KEY,
      poolId: "anthropic-api",
      providerType: "anthropic",
      timezone: "Asia/Shanghai",
    });
    await accounts.add([
      { name: "first", key: "sk-ant-first-test" },
      { name: "second", key: "sk-ant-second-test" },
    ]);
    await accounts.update(accounts.entries()[0]!.id, { priority: 0 });
    const calls: string[] = [];
    const delta =
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"OK"}}\n\n';
    const pool = createApiKeyPoolClient({
      accounts,
      strategy: "manual_priority",
      models: ["m"],
      protocol: "anthropic_messages",
      createClient: (key) => ({
        ...client(async () => ({})),
        nativeProtocolProfile: "anthropic_messages",
        async *nativePassthroughStream() {
          calls.push(key);
          yield 'event: message_start\ndata: {"type":"message_start","message":{"id":"test"}}\n\n';
          if (key.includes("first")) {
            if (partial) yield delta;
            yield 'event: error\ndata: {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}\n\n';
          } else yield delta;
        },
      }),
    });
    let text = "";
    for await (const chunk of pool.nativePassthroughStream!({
      protocol: "anthropic_messages",
      body: { model: "m" },
      mutations: {},
    }))
      text += chunk;
    expect(calls).toHaveLength(partial ? 1 : 2);
    expect(text).toContain('"text":"OK"');
    expect(text.includes("event: error")).toBe(partial);
    expect(accounts.entries()[0]!.state).toBe(partial ? "ready" : "quota_exhausted");
  });
  it("rejects credentials for another provider before persistence or replacement", async () => {
    const { store, data } = memoryStore();
    const a = new ApiKeyAccounts({
      store,
      encKey: KEY,
      poolId: "anthropic-api",
      providerType: "anthropic",
      timezone: "Asia/Shanghai",
    });
    await expect(a.add([{ name: "wrong", key: "sk-proj-wrong-test" }])).rejects.toThrow(
      "selected provider type",
    );
    await expect(a.add([{ name: "oauth", key: "sk-ant-oat01-test" }])).rejects.toThrow(
      "selected provider type",
    );
    expect(data.size).toBe(0);
    await a.add([{ name: "valid", key: "sk-ant-usr-test" }]);
    await expect(a.update(a.entries()[0]!.id, { key: "sk-proj-wrong-test" })).rejects.toThrow(
      "selected provider type",
    );
  });
  it("rotates 100 concurrent stateless requests evenly, even with a soft session key", async () => {
    const s = await setup(5);
    const calls = new Map<string, number>();
    const pool = createApiKeyPoolClient({
      accounts: s.accounts,
      models: ["m"],
      protocol: "openai_chat",
      createClient: (key) =>
        client(async () => {
          calls.set(key, (calls.get(key) ?? 0) + 1);
          return {};
        }),
    });
    await Promise.all(
      Array.from({ length: 100 }, () =>
        pool.chatCompletion({ ...REQ, metadata: { session_id: "same-session" } }),
      ),
    );
    expect([...calls.values()]).toEqual([20, 20, 20, 20, 20]);
    expect(JSON.stringify([...s.data.values()])).not.toContain("sk-proj-test");
    expect(JSON.stringify(await s.accounts.list())).not.toContain("sk-proj-test");
  });

  it("parks a billing failure durably and recovers with one probe across pool instances", async () => {
    const s = await setup();
    let exhausted = true;
    const calls: string[] = [];
    const factory = (key: string) =>
      client(async () => {
        calls.push(key);
        if (key.endsWith("-0") && exhausted)
          throw new UpstreamError(
            "upstream_error",
            "no credits",
            { error: { code: "credit_balance_exhausted" } },
            429,
          );
        return { ok: true };
      });
    const pool = createApiKeyPoolClient({
      accounts: s.accounts,
      models: ["m"],
      protocol: "openai_chat",
      createClient: factory,
    });
    await pool.chatCompletion(REQ);
    await pool.chatCompletion(REQ);
    expect(calls.filter((k) => k.endsWith("-0"))).toHaveLength(1);
    const rows = await s.accounts.list();
    expect(rows[0]).toMatchObject({
      state: "quota_exhausted",
      nextRetryAt: s.now() + 86_400_000,
    });
    const restarted = new ApiKeyAccounts({
      store: s.store,
      encKey: KEY,
      poolId: "openai",
      timezone: "Asia/Shanghai",
      now: s.now,
    });
    expect((await restarted.list())[0]?.state).toBe("quota_exhausted");
    s.setTime(s.now() + 86_400_000);
    exhausted = false;
    const id = rows[0]!.id;
    const [a, b] = await Promise.all([s.accounts.acquire(id), restarted.acquire(id)]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    const winner = a ? s.accounts : restarted;
    await winner.settle((a ?? b)!, null);
    expect((await restarted.list())[0]?.state).toBe("ready");
  });

  it("backs off a failed recovery probe for 24h and never revives manual pauses", async () => {
    const s = await setup(1);
    const id = (await s.accounts.list())[0]!.id;
    const error = new UpstreamError(
      "upstream_error",
      "quota",
      { error: { type: "insufficient_quota" } },
      429,
    );
    await s.accounts.settle((await s.accounts.acquire(id))!, error);
    s.setTime(s.now() + 86_400_000);
    await s.accounts.settle((await s.accounts.acquire(id))!, error);
    expect((await s.accounts.list())[0]?.nextRetryAt).toBe(s.now() + 86_400_000);
    await s.accounts.update(id, { enabled: false });
    await s.accounts.retry(id);
    s.setTime(Date.parse("2026-12-01T00:00:00Z"));
    expect(await s.accounts.acquire(id)).toBeNull();
  });

  it("does not let an old credential result overwrite a replacement", async () => {
    const s = await setup(1);
    const id = (await s.accounts.list())[0]!.id;
    const old = (await s.accounts.acquire(id))!;
    await s.accounts.update(id, { key: "sk-proj-replacement" });
    await s.accounts.settle(
      old,
      new UpstreamError("upstream_error", "invalid", { error: { code: "invalid_api_key" } }, 401),
    );
    expect((await s.accounts.list())[0]?.state).toBe("ready");
  });

  it("does not retry a partial stream or deterministic client error", async () => {
    const s = await setup();
    let calls = 0;
    const pool = createApiKeyPoolClient({
      accounts: s.accounts,
      models: ["m"],
      protocol: "openai_chat",
      createClient: () => ({
        async chatCompletion() {
          calls++;
          throw new UpstreamError(
            "upstream_error",
            "bad body",
            { error: { code: "invalid_request_error" } },
            400,
          );
        },
        async *chatCompletionStream() {
          calls++;
          yield 'data: {"choices":[{"delta":{"content":"hello"}}]}\n\n';
          throw new Error("disconnected");
        },
      }),
    });
    await expect(pool.chatCompletion(REQ)).rejects.toThrow("bad body");
    expect(calls).toBe(1);
    const chunks: string[] = [];
    await expect(
      (async () => {
        for await (const chunk of pool.chatCompletionStream(REQ)) chunks.push(chunk);
      })(),
    ).rejects.toThrow("disconnected");
    expect(chunks).toHaveLength(1);
    expect(calls).toBe(2);
  });

  it("rejects a previous response pinned to a replaced credential generation before sending", async () => {
    const s = await setup(1);
    let owner = "";
    const calls: string[] = [];
    const pool = createApiKeyPoolClient({
      accounts: s.accounts,
      models: ["m"],
      protocol: "openai_responses",
      onSelect: (id) => {
        owner = id;
      },
      createClient: (key) => ({
        ...client(async () => ({})),
        nativeProtocolProfile: "generic_openai_responses",
        async nativePassthrough() {
          calls.push(key);
          return { id: "resp_owned_by_old_key" };
        },
      }),
    });
    await pool.nativePassthrough!({ model: "m", input: "first" });
    const oldOwner = owner;
    await s.accounts.update((await s.accounts.list())[0]!.id, { key: "sk-proj-replacement" });
    await expect(
      pool.nativePassthrough!(
        {
          model: "m",
          input: "private continuation",
          previous_response_id: "resp_owned_by_old_key",
        },
        { statefulAccount: oldOwner },
      ),
    ).rejects.toThrow();
    expect(calls).toEqual(["sk-proj-test-0"]);
  });

  it("reports an unavailable managed pool before the first Responses frame", async () => {
    const { accounts } = await setup(1);
    await accounts.update(accounts.entries()[0]!.id, { enabled: false });
    const pool = createApiKeyPoolClient({
      accounts,
      models: ["m"],
      protocol: "openai_responses",
      createClient: () => ({
        ...client(async () => ({})),
        async *nativePassthroughStream() {
          yield "unexpected upstream call";
        },
      }),
    });
    const source = pool.nativePassthroughStream!({
      protocol: "openai_responses",
      body: { model: "m" },
      mutations: {},
    });
    const stream = guardPreOutputFailure(source, preOutputClassifierFor("openai_responses")!);
    await expect(stream.next()).rejects.toMatchObject({
      message: "oauth pool has no schedulable account",
      upstreamStatus: null,
    });
  });

  it("preserves the billing reason when an in-flight request later reports a rate limit", async () => {
    const { accounts } = await setup(1);
    const id = accounts.entries()[0]!.id;
    const first = (await accounts.acquire(id))!;
    const second = (await accounts.acquire(id))!;
    const rejected = (code: string) =>
      new UpstreamError("upstream_error", code, { error: { code, message: code } }, 429);
    await accounts.settle(first, rejected("credit_balance_exhausted"));
    const [before] = await accounts.list();
    await accounts.settle(second, rejected("rate_limit_exceeded"));
    expect((await accounts.list())[0]).toMatchObject({
      state: "quota_exhausted",
      nextRetryAt: before?.nextRetryAt,
      reason: "credit_balance_exhausted",
      reasonMessage: "credit_balance_exhausted",
    });
  });

  it.each([
    new UpstreamError(
      "upstream_error",
      "rate limited",
      { error: { code: "rate_limit_exceeded" } },
      429,
    ),
    new UpstreamError(
      "upstream_error",
      "missing model",
      { error: { code: "model_not_found" } },
      404,
    ),
    new Error("connection failed"),
  ])("backs off an unsuccessful quota recovery for a day: %s", async (error) => {
    const s = await setup(1);
    const id = (await s.accounts.list())[0]!.id;
    await s.accounts.settle(
      (await s.accounts.acquire(id))!,
      new UpstreamError(
        "upstream_error",
        "credits",
        { error: { code: "credit_balance_exhausted" } },
        429,
      ),
    );
    s.setTime(s.now() + 86_400_000);
    await s.accounts.settle((await s.accounts.acquire(id))!, error, "m");
    expect((await s.accounts.list())[0]?.nextRetryAt).toBe(s.now() + 86_400_000);
    expect(await s.accounts.acquire(id)).toBeNull();
  });

  it("rechecks model restrictions immediately before sending a selected request", async () => {
    const s = await setup(2);
    const id = (await s.accounts.list())[0]!.id;
    const acquire = s.accounts.acquire.bind(s.accounts);
    let changed = false;
    s.accounts.acquire = async (...args: Parameters<typeof acquire>) => {
      if (!changed) {
        changed = true;
        await s.accounts.update(id, { models: [] });
      }
      return acquire(...args);
    };
    const calls: string[] = [];
    const pool = createApiKeyPoolClient({
      accounts: s.accounts,
      models: ["m"],
      protocol: "openai_chat",
      createClient: (key) =>
        client(async () => {
          calls.push(key);
          return {};
        }),
    });
    await pool.chatCompletion(REQ);
    expect(calls).toEqual(["sk-proj-test-1"]);
  });

  it("shortens stored monthly quota waits once and honors the saved deadline after restart", async () => {
    const s = await setup(3);
    const [legacy, sooner, limited] = s.accounts.entries();
    const day = 86_400_000;
    const deadline = s.now() + day;
    const monthly = Date.parse("2026-10-31T16:00:00Z");
    await s.store.set(
      "provider.api_keys.openai",
      encryptSecret(
        JSON.stringify({
          accounts: [
            { ...legacy, state: "quota_exhausted", nextRetryAt: monthly },
            { ...sooner, state: "quota_exhausted", nextRetryAt: deadline - 1000 },
            { ...limited, state: "cooldown", nextRetryAt: monthly },
          ],
        }),
        KEY,
      ),
    );

    expect((await s.accounts.list()).map((a) => a.nextRetryAt)).toEqual([
      deadline,
      deadline - 1000,
      monthly,
    ]);
    const restarted = new ApiKeyAccounts({
      store: s.store,
      encKey: KEY,
      poolId: "openai",
      providerType: "openai",
      timezone: "Asia/Shanghai",
      now: s.now,
    });
    s.setTime(deadline - 1);
    expect(await restarted.acquire(legacy!.id)).toBeNull();
    s.setTime(deadline);
    expect((await restarted.acquire(legacy!.id))?.probeId).toBeTruthy();
  });
});

it("redacts account credentials before exposing a saved upstream reason", async () => {
  const { accounts } = await setup(1);
  const a = accounts.entries()[0]!;
  await accounts.settle(
    (await accounts.acquire(a.id))!,
    new UpstreamError(
      "upstream_error",
      "billing",
      { error: { code: "credit_balance_exhausted", message: `Rejected key ${a.key}` } },
      429,
    ),
  );
  expect((await accounts.list())[0]?.reasonMessage).toBe("Rejected key [redacted]");
});

describe("compatible provider accounts", () => {
  it("stores arbitrary keys and proxy credentials encrypted, masks reads and rebuilds on proxy changes", async () => {
    const { store, data } = memoryStore();
    const accounts = new ApiKeyAccounts({
      store,
      encKey: KEY,
      poolId: "kimi",
      providerType: "compatible",
      timezone: "UTC",
    });
    await accounts.add([{ name: "Primary", key: "vendor-key-without-sk-prefix" }]);
    const id = accounts.entries()[0]!.id;
    const generation = accounts.entries()[0]!.generation;
    await accounts.update(id, {
      proxy: { type: "http", host: "127.0.0.1", port: 8080, password: "private-proxy-password" },
      parameters: { temperature: 0.4 },
      priority: 3,
    });
    expect(accounts.entries()[0]!.generation).toBe(generation);
    expect(accounts.entries()[0]!.transportGeneration).toBeTypeOf("string");
    const view = await accounts.list();
    expect(JSON.stringify(view)).not.toContain("private-proxy-password");
    expect(view[0]).toMatchObject({
      priority: 3,
      proxy: { hasPassword: true },
      parameters: { temperature: 0.4 },
    });
    expect(JSON.stringify([...data.values()])).not.toContain("vendor-key-without");
    await accounts.update(id, { proxy: { type: "http", host: "127.0.0.1", port: 8080 } });
    expect(accounts.entries()[0]?.proxy?.password).toBe("private-proxy-password");
  });
});
