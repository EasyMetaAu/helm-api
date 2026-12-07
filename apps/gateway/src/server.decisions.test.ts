import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  ApiKeyAccounts,
  createRuntimeMemoryCoordinator,
  createSqliteDb,
  encryptSecret,
  hashKey,
  SqliteConfigStore,
  SqliteKeyStore,
  SqliteOAuthTokenStore,
  SqliteOAuthUsageStore,
} from "@helm/core";
import { DecisionsEnvelopeSchema } from "@helm/shared";
import { expect, it, vi } from "vitest";
import { loadBundledCodexModels } from "./oauth/codex-bundled-models.js";
import { buildServer, type ServerHandle } from "./server.js";

it("wires Decisions through the real server and stores metadata without any payload/session rows", async () => {
  const directory = await mkdtemp(join(tmpdir(), "helm-jev-test-"));
  const db = createSqliteDb(join(directory, "helm.db"));
  let server: ServerHandle | undefined;
  const logs: unknown[] = [];
  try {
    await new SqliteKeyStore(db).createKey({
      keyId: "jev-test",
      hash: hashKey("synthetic-test-key"),
      prefix: "helm_test",
      accountId: "test",
      role: "root",
      allowCustomModel: true,
      requestContentMode: "payload",
      budgetRequests: 6,
    });
    vi.stubEnv("HELM_DATA_DIR", directory);
    vi.stubEnv("HELM_SIGNALS_DISABLED", "1");
    vi.stubEnv("HELM_OAUTH_ENC_KEY", Buffer.alloc(32, 11).toString("base64"));
    vi.stubEnv("OPENROUTER_API_KEY", "synthetic-upstream-key");
    vi.stubEnv("OPENAI_API_KEY", "synthetic-openai-key");
    vi.stubEnv("GEMINI_API_KEY", "synthetic-google-key");
    vi.stubEnv("HELM_PROVIDER_BASE_URL", "https://mock.invalid");
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const body = JSON.parse(String(init?.body));
      const headers = new Headers(init?.headers);
      if (String(url) === "https://mock.invalid/decisions") {
        if (body.model === "gpt-6-luna") {
          expect(headers.get("authorization")).toBe("Bearer synthetic-openai-key");
          return Response.json({
            model: body.model,
            answers: [{ name: "q", type: "predicate", probability: 0.9 }],
          });
        }
        expect(body.model).toBe("gemini-decision-1");
        expect(headers.get("x-goog-api-key")).toBe("synthetic-google-key");
        return Response.json({ answers: { q: { type: "noul", noul: 0.9 } } });
      }
      if (String(url) !== "https://mock.invalid/alpha/decisions")
        throw new Error("Unexpected external request");
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer synthetic-upstream-key");
      if (body.state === "PRIVATE_ERROR_MARKER")
        return new Response("PRIVATE_UPSTREAM_MARKER", { status: 500 });
      return Response.json({
        model: body.model === "~typesafe/jev-latest" ? "typesafe/jev-1.13-20260917" : body.model,
        answers: { q: { type: "noul", noul: 0.9 } },
      });
    });
    vi.stubGlobal("fetch", fetcher);
    server = await buildServer({
      configDir: resolve("config"),
      memoryCoordinator: createRuntimeMemoryCoordinator({
        capacityBytes: () => Number.MAX_SAFE_INTEGER,
      }),
      resourcePressure: { shouldRun: async () => false, shouldRunHeavy: async () => false },
      logger: {
        log: (...args) => {
          logs.push(args);
        },
      },
    });
    for (const [model, state, status] of [
      ["~typesafe/jev-latest", "PRIVATE_OK_MARKER", 200],
      ["jev-decision", "PRIVATE_LANE", 200],
      ["gpt-6-luna", "PRIVATE_OPENAI", 200],
      ["gemini-decision-1", "PRIVATE_GOOGLE", 200],
      ["openai/gpt-6-luna-decisions", "PRIVATE_ROUTED_OPENAI", 200],
      ["~typesafe/jev-latest", "PRIVATE_ERROR_MARKER", 502],
      ["gpt-6-luna", "PRIVATE_CAP_MARKER", 429],
    ] as const) {
      const res = await server.app.request("/v1/decisions", {
        method: "POST",
        headers: {
          Authorization: "Bearer synthetic-test-key",
          "content-type": "application/json",
          "x-session-id": "PRIVATE_SESSION_MARKER",
        },
        body: JSON.stringify({
          model,
          state,
          questions: { q: { type: "noul", instructions: "PRIVATE_QUESTION_MARKER" } },
        }),
      });
      expect(
        res.status,
        model + " requests: " + fetcher.mock.calls.map(([url]) => String(url)).join(", "),
      ).toBe(status);
      const result = await res.json();
      if (model === "jev-decision")
        expect(result).toMatchObject({
          requested_model: model,
          model: "typesafe/jev-1.14-20261014",
        });
      if (model === "gemini-decision-1") expect(result).toMatchObject({ model_source: "request" });
      if (status === 200)
        expect(DecisionsEnvelopeSchema.parse(result).usage).toEqual({
          input_tokens: null,
          output_tokens: null,
          cost: null,
        });
    }
    expect(fetcher).toHaveBeenCalledTimes(6);
    const rows = db.$sqlite
      .prepare("SELECT decision_json FROM telemetry WHERE api_key_id = ?")
      .all("jev-test");
    expect(rows).toHaveLength(7);
    expect(JSON.stringify([rows, logs])).not.toMatch(
      /PRIVATE_|synthetic-(test|upstream|openai|google)-key/,
    );
    for (const table of [
      "request_payloads",
      "sessions",
      "session_revisions",
      "session_revision_body_chunks",
    ]) {
      expect(db.$sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    }
  } finally {
    await server?.dispose?.();
    db.$sqlite.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});

it.each([
  { isFedramp: false, expected: 200 },
  { isFedramp: true, expected: 503 },
])("routes native Decisions with the account's endpoint restriction (FedRAMP=$isFedramp)", async ({
  isFedramp,
  expected,
}) => {
  const directory = await mkdtemp(join(tmpdir(), "helm-decisions-codex-"));
  const db = createSqliteDb(join(directory, "helm.db"));
  let server: ServerHandle | undefined;
  try {
    const encKey = Buffer.alloc(32, 12);
    await new SqliteKeyStore(db).createKey({
      keyId: "decisions",
      hash: hashKey("synthetic-client-key"),
      prefix: "test",
      accountId: "test",
      role: "root",
      allowCustomModel: true,
    });
    await new SqliteOAuthTokenStore(db).upsert({
      providerId: "openai-codex",
      account: "subscription",
      accessEnc: encryptSecret("synthetic-subscription", encKey),
      refreshEnc: encryptSecret("synthetic-refresh", encKey),
      expiresAt: 9_999_999_999_999,
      meta: JSON.stringify({ isFedramp }),
      updatedAt: 1,
    });
    vi.stubEnv("HELM_DATA_DIR", directory);
    vi.stubEnv("HELM_SIGNALS_DISABLED", "1");
    vi.stubEnv("HELM_OAUTH_ENC_KEY", encKey.toString("base64"));
    vi.stubEnv("OPENAI_API_KEY", "");
    vi.stubEnv("HELM_PROVIDER_BASE_URL", "https://custom-upstream.invalid");
    const model = "gpt-6-luna";
    const catalogEntry = loadBundledCodexModels().find((entry) => entry.slug === model);
    expect(catalogEntry).toBeDefined();
    const managed = vi.fn((_key: string) =>
      Response.json({ model, answers: [{ name: "lamp", type: "predicate", probability: 0.25 }] }),
    );
    const primary = vi.fn(() => new Response(null, { status: 429 }));
    const submit = vi.fn(async (init?: RequestInit) => {
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer synthetic-subscription");
      expect(init?.redirect).toBe("error");
      expect(JSON.parse(String(init?.body))).toEqual({
        model,
        input: "lamp on",
        questions: [{ type: "predicate", name: "lamp", instructions: "Is it on?" }],
      });
      return Response.json({
        model,
        answers: [{ name: "lamp", type: "predicate", probability: 1 }],
        usage: { input_tokens: 12, output_tokens: 0 },
      });
    });
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (url, init) => {
        if (String(url).includes("/models?")) return Response.json({ models: [catalogEntry] });
        if (String(url) === "https://custom-upstream.invalid/decisions") {
          expect(new Headers(init?.headers).get("authorization")).toMatch(
            /^Bearer (synthetic-api-key|sk-test-decisions-[ab])$/,
          );
          const key = new Headers(init?.headers).get("authorization") ?? "";
          return key.startsWith("Bearer sk-test-decisions-") ? managed(key) : primary();
        }
        if (String(url) === "https://api.openai.com/v1/decisions") return submit(init);
        throw new Error("Unexpected network destination");
      }),
    );
    server = await buildServer({
      configDir: resolve("config"),
      memoryCoordinator: createRuntimeMemoryCoordinator({
        capacityBytes: () => Number.MAX_SAFE_INTEGER,
      }),
      resourcePressure: { shouldRun: async () => false, shouldRunHeavy: async () => false },
      logger: { log: () => {} },
    });
    const request = {
      method: "POST",
      headers: { Authorization: "Bearer synthetic-client-key", "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        state: "lamp on",
        questions: { lamp: { type: "noul", instructions: "Is it on?" } },
      }),
    };
    const res = await server.app.request("/v1/decisions", request);
    expect(res.status).toBe(expected);
    const addKeys = async () => {
      const keys = new ApiKeyAccounts({
        store: new SqliteConfigStore(db),
        encKey,
        poolId: "openai",
        timezone: "Asia/Shanghai",
      });
      await keys.add([
        { name: "one", key: "sk-test-decisions-a" },
        { name: "two", key: "sk-test-decisions-b" },
      ]);
      const [one, two] = keys.entries();
      if (!one || !two) throw new Error("Missing test accounts");
      return { keys, one, two };
    };
    if (isFedramp) {
      expect(submit).not.toHaveBeenCalled();
      // A single available round-robin pool keeps its strategy, including under concurrency.
      const { keys, one, two } = await addKeys();
      await keys.update(one.id, { priority: 10 });
      await keys.update(two.id, { priority: 90 });
      const responses = await Promise.all([
        server.app.request("/v1/decisions", request),
        server.app.request("/v1/decisions", request),
      ]);
      expect(responses.map((r) => r.status)).toEqual([200, 200]);
      expect(managed.mock.calls.map(([key]) => key).sort()).toEqual([
        "Bearer sk-test-decisions-a",
        "Bearer sk-test-decisions-b",
      ]);
      return;
    }
    expect(await res.json()).toMatchObject({
      answers: { lamp: { type: "noul", noul: 1 } },
      usage: { input_tokens: 12, output_tokens: 0 },
    });
    expect(submit).toHaveBeenCalledOnce();
    const row = db.$sqlite
      .prepare("SELECT decision_json FROM telemetry WHERE api_key_id = ?")
      .get("decisions") as { decision_json: string };
    expect(JSON.parse(row.decision_json)).toMatchObject({
      serving_account: { provider_id: "openai-codex", account: "subscription" },
      provider_attempts: [{ provider_name: "openai-codex", provider_model: model }],
      final: { status: "ok", provider_model: model },
      request_content_mode: "none",
    });
    await vi.waitFor(async () => {
      const usage = await new SqliteOAuthUsageStore(db).queryRange(0, Date.now() + 1);
      expect(usage).toMatchObject([
        { providerId: "openai-codex", account: "subscription", requests: 1, tokens: 12 },
      ]);
    });
    vi.stubEnv("OPENAI_API_KEY", "synthetic-api-key");
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
    random.mockReturnValueOnce(0.99).mockReturnValueOnce(0.01);
    expect((await server.app.request("/v1/decisions", request)).status).toBe(429);
    expect(primary).toHaveBeenCalledOnce();
    expect(submit).toHaveBeenCalledOnce();
    vi.stubEnv("OPENAI_API_KEY", "");
    submit.mockResolvedValueOnce(
      Response.json({
        model,
        answers: [{ type: "refusal", name: "lamp" }],
        usage: { input_tokens: 8, output_tokens: 0 },
      }),
    );
    expect((await server.app.request("/v1/decisions", request)).status).toBe(422);
    await vi.waitFor(async () => {
      const usage = await new SqliteOAuthUsageStore(db).queryRange(0, Date.now() + 1);
      expect(usage).toMatchObject([{ account: "subscription", requests: 2, tokens: 20 }]);
    });
    // One static key and one subscription at priority 50: either can win.
    vi.stubEnv("OPENAI_API_KEY", "synthetic-api-key");
    random.mockReturnValueOnce(0.01).mockReturnValueOnce(0.99);
    expect((await server.app.request("/v1/decisions", request)).status).toBe(200);

    const { keys, one, two } = await addKeys();
    const { app } = server;
    const expectProbability = async (expected: number) => {
      const response = await app.request("/v1/decisions", request);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ answers: { lamp: { noul: expected } } });
    };
    // For these draws a 2:1 pool wins, but a 1:1 pool loses.
    random.mockReturnValueOnce(0.3).mockReturnValueOnce(0.5);
    await expectProbability(0.25);
    await keys.update(two.id, { models: ["another-model"] });
    random.mockReturnValueOnce(0.3).mockReturnValueOnce(0.5);
    await expectProbability(1);
    await keys.update(one.id, { priority: 90 });
    await expectProbability(1);
    await keys.update(one.id, { priority: 10 });
    await expectProbability(0.25);
    managed.mockImplementationOnce(() =>
      Response.json(
        { error: { code: "insufficient_quota", message: "private error detail" } },
        { status: 429 },
      ),
    );
    expect((await server.app.request("/v1/decisions", request)).status).toBe(429);
    await expectProbability(1);
    await keys.refresh();
    expect(keys.entries().find((a) => a.id === one.id)).toMatchObject({
      state: "quota_exhausted",
      reason: "insufficient_quota",
      reasonMessage: null,
    });
  } finally {
    await server?.dispose?.();
    db.$sqlite.close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});
