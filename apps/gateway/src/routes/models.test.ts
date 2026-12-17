import { once } from "node:events";
import { createServer } from "node:http";
import {
  type ApiKeyRecord,
  CODEX_RESPONSES_WEBSOCKET_SESSION_HEADER,
  type CodexModelInfo,
  createGenericOpenAIResponsesClient,
  hashKey,
  loadRuntimeCatalog,
  type OpenAICodexModelsResult,
  parseLanesConfig,
} from "@helm/core";
import { type CatalogEntry, createNativePassthroughCarrier, type ModelsList } from "@helm/shared";
import { describe, expect, it, vi } from "vitest";
import { createApp } from "../app.js";
import { createCodexResponsesWebSocketConnector } from "../codex-responses-websocket.js";
import { authMiddleware } from "../middleware/auth.js";
import { installResponsesWebSocketBridge } from "../responses-websocket.js";
import { type ModelsRouteDeps, registerModelsRoute } from "./models.js";

const lanes = parseLanesConfig({
  economy: { primary: "deepseek/flash", fallback: ["balanced"] },
  balanced: { primary: "deepseek/pro", fallback: [] },
});

const catalog = new Map<string, CatalogEntry>([
  [
    "deepseek/pro",
    {
      modelKey: "deepseek/pro",
      capabilities: {
        supportsTools: true,
        jsonOutput: "schema",
        supportsVision: false,
        supportsStreaming: true,
        maxContextTokens: 128_000,
        maxOutputTokens: 8_000,
      },
      pricing: {
        inputPerMTokUsd: 0.5,
        outputPerMTokUsd: 1.5,
        cacheReadPerMTokUsd: null,
        cacheWritePerMTokUsd: null,
      },
      source: "override",
    },
  ],
]);

const providerAliases = ["deepseek/pro", "deepseek/flash"];

function record(overrides: Partial<ApiKeyRecord> = {}): ApiKeyRecord {
  return {
    key_id: "k1",
    hash: hashKey("helm_live_secret"),
    prefix: "helm_live_ab",
    account_id: "acct",
    role: "user",
    name: null,
    allowed_lanes: null,
    allow_custom_model: false,
    blocked_models: null,
    allow_fast_mode: false,
    disabled: false,
    rate_limit_rpm: null,
    rate_limit_tpm: null,
    budget_requests: null,
    budget_tokens: null,
    budget_spend_usd: null,
    budget_window_seconds: null,
    over_budget_behavior: "degrade",
    degrade_lane: null,
    concurrency_limit: null,
    memory_mode: "off" as const,
    memory_project_id: null,
    memory_thread_source: "header" as const,
    request_content_mode: null,
    max_reasoning_effort: null,
    ...overrides,
  };
}

function buildApp(
  rec: ApiKeyRecord | null,
  oauthAliases?: () => Iterable<string>,
  lanesThunk: () => typeof lanes = () => lanes,
  codexModels?: ModelsRouteDeps["codexModels"],
  onCodexModelsListed?: (keyId: string, clientVersion: string, etag: string) => void,
  modelNames?: ModelsRouteDeps["modelNames"],
  codexModelsTimeoutMs?: number,
) {
  const getByHash = vi.fn().mockResolvedValue(rec);
  const app = createApp({ logger: { log: () => {} } });
  const auth = authMiddleware({
    keyStore: { getByHash },
    enforceClientPolicy: true,
    log: () => {},
  });
  app.use("/v1/models", auth);
  app.use("/v1/models/*", auth);
  registerModelsRoute(app, {
    lanes: lanesThunk,
    catalog,
    providerAliases,
    oauthAliases,
    codexModels,
    codexModelsTimeoutMs,
    onCodexModelsListed,
    modelNames,
  });
  return app;
}

const AUTH = { Authorization: "Bearer helm_live_secret" } as const;

describe("GET /v1/models", () => {
  it("serves all native media cards from the runtime config with original currencies and units", async () => {
    const runtimeCatalog = loadRuntimeCatalog({ configDir: "config" });
    const mediaAliases = [...runtimeCatalog.values()]
      .filter((entry) => entry.pricing.media !== undefined)
      .map((entry) => entry.modelKey);
    const app = createApp({ logger: { log: () => {} } });
    app.use(
      "/v1/models",
      authMiddleware({
        keyStore: { getByHash: vi.fn().mockResolvedValue(record({ allow_custom_model: true })) },
        log: () => {},
      }),
    );
    registerModelsRoute(app, {
      lanes: () => lanes,
      catalog: runtimeCatalog,
      providerAliases: mediaAliases,
    });
    const response = await app.request("/v1/models", { headers: AUTH });
    expect(response.status).toBe(200);
    const body = (await response.json()) as ModelsList;
    const models = body.data.filter((item) => item.type === "model");
    expect(models).toHaveLength(40);
    expect(mediaAliases).toEqual(
      expect.arrayContaining([
        "ark/seedream-5.5",
        "bailian/happywan",
        "bailian/qwen-audio-3.1-asr-flash",
        "bailian/qwen-audio-3.1-realtime-flash",
        "doubao-voice/seed-tts-3.0",
      ]),
    );
    expect(models.map((model) => model.id).sort()).toEqual([...mediaAliases].sort());
    for (const model of models) {
      expect(model.pricing).toEqual(runtimeCatalog.get(model.id)?.pricing);
      expect(model.pricing?.media?.rates.length).toBeGreaterThan(0);
    }
  });

  it("requires auth: 401 without a key", async () => {
    const res = await buildApp(record()).request("/v1/models");
    expect(res.status).toBe(401);
    expect(((await res.json()) as Record<string, unknown>).error_class).toBe("auth_error");
  });

  it("normal key: lists lanes + auto only (no concrete aliases)", async () => {
    const res = await buildApp(record()).request("/v1/models", { headers: AUTH });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ModelsList;
    expect(body.object).toBe("list");
    expect(body.data.map((m) => m.id)).toEqual(["economy", "balanced", "auto"]);
    expect(body.data.every((m) => m.type === "lane")).toBe(true);
  });

  it("keeps null and empty allowed_lanes in separate cache buckets", async () => {
    const unrestrictedSecret = "helm_live_unrestricted";
    const deniedSecret = "helm_live_denied";
    const unrestricted = record({
      key_id: "free",
      hash: hashKey(unrestrictedSecret),
      allowed_lanes: null,
    });
    const denied = record({ key_id: "denied", hash: hashKey(deniedSecret), allowed_lanes: [] });
    const getByHash = vi.fn(async (hash: string) => {
      if (hash === unrestricted.hash) return unrestricted;
      if (hash === denied.hash) return denied;
      return null;
    });
    const lanesSpy = vi.fn(() => lanes);
    const app = createApp({ logger: { log: () => {} } });
    app.use("/v1/models", authMiddleware({ keyStore: { getByHash }, log: () => {} }));
    registerModelsRoute(app, { lanes: lanesSpy, catalog, providerAliases });

    const free = (await (
      await app.request("/v1/models", {
        headers: { Authorization: `Bearer ${unrestrictedSecret}` },
      })
    ).json()) as ModelsList;
    const none = (await (
      await app.request("/v1/models", { headers: { Authorization: `Bearer ${deniedSecret}` } })
    ).json()) as ModelsList;

    expect(free.data.map((model) => model.id)).toEqual(["economy", "balanced", "auto"]);
    expect(none.data).toEqual([]);
    expect(lanesSpy).toHaveBeenCalledTimes(2);
  });

  it("allow_custom_model key: appends aliases with capabilities + pricing", async () => {
    const res = await buildApp(record({ allow_custom_model: true })).request("/v1/models", {
      headers: AUTH,
    });
    const body = (await res.json()) as ModelsList;
    const ids = body.data.map((m) => m.id);
    expect(ids).toContain("deepseek/pro");
    expect(ids).toContain("deepseek/flash");
    const pro = body.data.find((m) => m.id === "deepseek/pro");
    expect(pro?.type).toBe("model");
    expect(pro?.pricing?.inputPerMTokUsd).toBe(0.5);
    expect(pro?.lanes?.sort()).toEqual(["balanced", "economy"]);
  });

  it("allow_custom_model key: hides blocked aliases from model discovery", async () => {
    const res = await buildApp(
      record({ allow_custom_model: true, blocked_models: ["deepseek/pro"] }),
    ).request("/v1/models", {
      headers: AUTH,
    });
    const body = (await res.json()) as ModelsList;
    const ids = body.data.map((m) => m.id);
    expect(ids).toContain("economy");
    expect(ids).not.toContain("balanced");
    expect(ids).toContain("deepseek/flash");
    expect(ids).not.toContain("deepseek/pro");
  });

  it("allow_custom_model key: includes live subscription (OAuth) aliases", async () => {
    // Real subscription alias shape: `<providerId>/<model>` where providerId can
    // contain a hyphen (ROUTABLE_OAUTH keys, e.g. `openai-codex`). owned_by must be
    // the FULL prefix before the first slash, not a truncation.
    const res = await buildApp(record({ allow_custom_model: true }), () => [
      "openai-codex/gpt-5.6-sol",
      "deepseek/pro", // overlaps a configured alias -> deduped, listed once
    ]).request("/v1/models", { headers: AUTH });
    const body = (await res.json()) as ModelsList;
    const ids = body.data.map((m) => m.id);
    expect(ids).toContain("openai-codex/gpt-5.6-sol");
    expect(ids.filter((id) => id === "deepseek/pro")).toHaveLength(1);
    const codex = body.data.find((m) => m.id === "openai-codex/gpt-5.6-sol");
    expect(codex?.type).toBe("model");
    expect(codex?.owned_by).toBe("openai-codex");
  });

  it("does not serve a cached OAuth alias after its live entitlement disappears", async () => {
    const mediaLanes = parseLanesConfig({
      ...lanes,
      "grok-imagine-image": { primary: "xai/grok-imagine-image", fallback: [] },
    });
    let aliases = ["xai/grok-imagine-image"];
    const app = buildApp(
      record({ allow_custom_model: true }),
      () => aliases,
      () => mediaLanes,
    );
    const listed = (await (
      await app.request("/v1/models", { headers: AUTH })
    ).json()) as ModelsList;
    expect(listed.data.map((model) => model.id)).toContain("xai/grok-imagine-image");
    expect(listed.data.map((model) => model.id)).toContain("grok-imagine-image");

    aliases = [];
    const expired = (await (
      await app.request("/v1/models", { headers: AUTH })
    ).json()) as ModelsList;
    expect(expired.data.map((model) => model.id)).not.toContain("xai/grok-imagine-image");
    expect(expired.data.map((model) => model.id)).not.toContain("grok-imagine-image");
  });

  it("hides an OAuth-only lane from a normal key after entitlement disappears", async () => {
    const mediaLanes = parseLanesConfig({
      ...lanes,
      "grok-imagine-image": { primary: "xai/grok-imagine-image", fallback: [] },
    });
    let aliases = ["xai/grok-imagine-image"];
    const app = buildApp(
      record(),
      () => aliases,
      () => mediaLanes,
    );
    const listed = (await (
      await app.request("/v1/models", { headers: AUTH })
    ).json()) as ModelsList;
    expect(listed.data.map((model) => model.id)).toContain("grok-imagine-image");

    aliases = [];
    const expired = (await (
      await app.request("/v1/models", { headers: AUTH })
    ).json()) as ModelsList;
    expect(expired.data.map((model) => model.id)).not.toContain("grok-imagine-image");
  });

  it("normal key: subscription aliases stay hidden (lane abstraction)", async () => {
    const res = await buildApp(record(), () => ["openai-codex/gpt-5.6-sol"]).request("/v1/models", {
      headers: AUTH,
    });
    const body = (await res.json()) as ModelsList;
    expect(body.data.map((m) => m.id)).toEqual(["economy", "balanced", "auto"]);
  });

  it("returns the Codex ModelInfo envelope and ETag when client_version is present", async () => {
    const codexModel = {
      slug: "gpt-5.6-sol",
      display_name: "GPT-5.6 Sol",
      priority: 1,
      use_responses_lite: true,
    } as CodexModelInfo;
    const codexModels = vi.fn(
      async (): Promise<OpenAICodexModelsResult> => ({
        models: [codexModel],
        etag: '"helm-codex-test"',
        reasoningIncluded: true,
      }),
    );
    const onCodexModelsListed = vi.fn();
    const app = buildApp(
      record({ allow_custom_model: true }),
      () => ["openai-codex/gpt-5.6-sol"],
      () => lanes,
      codexModels,
      onCodexModelsListed,
    );

    const res = await app.request("/v1/models?client_version=0.145.0", { headers: AUTH });

    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toBe('"helm-codex-test"');
    expect(res.headers.get("x-reasoning-included")).toBe("true");
    expect(await res.json()).toEqual({ models: [codexModel] });
    expect(codexModels).toHaveBeenCalledWith({
      clientVersion: "0.145.0",
      allowCustomModel: true,
      allowedLanes: null,
      blockedModels: null,
      signal: expect.any(AbortSignal),
    });
    expect(onCodexModelsListed).toHaveBeenCalledWith("k1", "0.145.0", '"helm-codex-test"');
  });

  it("omits x-reasoning-included unless native discovery explicitly enables it", async () => {
    const app = buildApp(
      record({ allow_custom_model: true }),
      undefined,
      () => lanes,
      () => ({
        models: [{ slug: "gpt-5.6-sol" } as CodexModelInfo],
        reasoningIncluded: false,
      }),
    );

    const res = await app.request("/v1/models?client_version=0.145.0", { headers: AUTH });

    expect(res.status).toBe(200);
    expect(res.headers.get("x-reasoning-included")).toBeNull();
  });

  it("normalizes prerelease client_version before discovery and ETag tracking", async () => {
    const codexModels = vi.fn(
      async (): Promise<OpenAICodexModelsResult> => ({
        models: [],
        etag: '"helm-codex-prerelease"',
      }),
    );
    const onCodexModelsListed = vi.fn();
    const app = buildApp(
      record({ allow_custom_model: true }),
      () => [],
      () => lanes,
      codexModels,
      onCodexModelsListed,
    );

    const res = await app.request("/v1/models?client_version=0.145.0-alpha.4", {
      headers: AUTH,
    });

    expect(res.status).toBe(200);
    expect(codexModels).toHaveBeenCalledWith(expect.objectContaining({ clientVersion: "0.145.0" }));
    expect(onCodexModelsListed).toHaveBeenCalledWith("k1", "0.145.0", '"helm-codex-prerelease"');
  });

  it("rejects an invalid client_version before model discovery", async () => {
    const codexModels = vi.fn();
    const app = buildApp(
      record({ allow_custom_model: true }),
      () => [],
      () => lanes,
      codexModels,
    );

    const res = await app.request("/v1/models?client_version=latest", { headers: AUTH });

    expect(res.status).toBe(400);
    expect(codexModels).not.toHaveBeenCalled();
  });

  it("passes key lane/model restrictions into native Codex discovery", async () => {
    const codexModels = vi.fn(
      (): OpenAICodexModelsResult => ({
        models: [],
      }),
    );
    const app = buildApp(
      record({
        allow_custom_model: true,
        allowed_lanes: ["economy"],
        blocked_models: ["openai-codex/gpt-5.6-sol"],
      }),
      () => ["openai-codex/gpt-5.6-sol"],
      () => lanes,
      codexModels,
    );

    const res = await app.request("/v1/models?client_version=0.145.0", { headers: AUTH });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ models: [] });
    expect(codexModels).toHaveBeenCalledWith({
      clientVersion: "0.145.0",
      allowCustomModel: true,
      allowedLanes: ["economy"],
      blockedModels: ["openai-codex/gpt-5.6-sol"],
      signal: expect.any(AbortSignal),
    });
  });

  it("propagates caller cancellation into native Codex discovery", async () => {
    const caller = new AbortController();
    let received: AbortSignal | undefined;
    const app = buildApp(
      record({ allow_custom_model: true }),
      undefined,
      () => lanes,
      (input) => {
        received = (input as { signal?: AbortSignal }).signal;
        return { models: [] };
      },
    );

    const response = await app.request("/v1/models?client_version=0.145.0", {
      headers: AUTH,
      signal: caller.signal,
    });
    caller.abort();

    expect(response.status).toBe(200);
    expect(received).toBeInstanceOf(AbortSignal);
    expect(received?.aborted).toBe(true);
  });

  it("reports an internal catalog deadline as 504 instead of a client disconnect", async () => {
    let catalogSignal: AbortSignal | undefined;
    const app = buildApp(
      record(),
      undefined,
      () => lanes,
      ({ signal }) => {
        catalogSignal = signal;
        return new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
        );
      },
      undefined,
      undefined,
      10,
    );
    const caller = new AbortController();
    const response = await app.request("/v1/models?client_version=0.162.0", {
      headers: AUTH,
      signal: caller.signal,
    });
    expect(catalogSignal?.aborted).toBe(true);
    expect(caller.signal.aborted).toBe(false);
    expect(response.status).toBe(504);
    expect(await response.json()).toMatchObject({ error: { code: "timeout" } });
  });

  it.each([
    false,
    true,
  ])("preserves caller cancellation when the catalog deadline fires: %s", async (atDeadline) => {
    const caller = new AbortController();
    const app = buildApp(
      record(),
      undefined,
      () => lanes,
      ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              if (atDeadline) caller.abort();
              reject(signal.reason);
            },
            { once: true },
          );
          if (!atDeadline) caller.abort();
        }),
      undefined,
      undefined,
      10,
    );
    const response = await app.request("/v1/models?client_version=0.162.0", {
      headers: AUTH,
      signal: caller.signal,
    });
    expect(response.status).toBe(499);
  });

  it.each([
    false,
    true,
  ])("rechecks authentication after a real catalog deadline and keeps relay continuation (revoked: %s)", async (revoked) => {
    const key = record();
    let catalogCalls = 0;
    const app = buildApp(
      key,
      undefined,
      () => lanes,
      ({ signal }) => {
        catalogCalls += 1;
        return new Promise((_resolve, reject) =>
          signal.addEventListener(
            "abort",
            () => {
              if (revoked) key.disabled = true;
              reject(signal.reason);
            },
            { once: true },
          ),
        );
      },
      undefined,
      undefined,
      10,
    );
    const modelRequests: Request[] = [];
    const server = createServer((_req, res) => {
      res.writeHead(404);
      res.end();
    });
    const bridge = installResponsesWebSocketBridge({
      server,
      preflightTimeoutMs: 1000,
      fetch: async (request) => {
        if (request.method === "GET") return app.fetch(request);
        modelRequests.push(request);
        return new Response(
          `event: response.completed\ndata: ${JSON.stringify({
            type: "response.completed",
            response: { id: `resp-${modelRequests.length}`, status: "completed", output: [] },
          })}\n\n`,
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("missing server address");
    const connector = vi.fn(createCodexResponsesWebSocketConnector({ timeoutMs: 1000 }));
    const httpFetch = vi.fn<typeof fetch>(async () => {
      throw new Error("unexpected HTTP fallback");
    });
    const client = createGenericOpenAIResponsesClient({
      config: { baseUrl: `http://127.0.0.1:${address.port}/v1`, apiKey: "helm_live_secret" },
      responsesWebSocketConnector: connector,
      fetch: httpFetch,
    });
    const consume = async (previous?: string) => {
      const body = {
        model: "mock-model",
        input: [],
        stream: true,
        ...(previous ? { previous_response_id: previous } : {}),
      };
      const carrier = createNativePassthroughCarrier({
        protocol: "openai_responses",
        body,
        headers: {
          version: "0.162.0-alpha.17.2",
          [CODEX_RESPONSES_WEBSOCKET_SESSION_HEADER]: "relay-session",
        },
      });
      let output = "";
      for await (const chunk of client.nativePassthroughStream?.(carrier) ?? []) output += chunk;
      return output;
    };
    try {
      if (revoked) {
        await expect(consume()).rejects.toMatchObject({ upstreamStatus: 401 });
        expect(modelRequests).toHaveLength(0);
      } else {
        expect(await consume()).toContain('"id":"resp-1"');
        expect(await consume("resp-1")).toContain('"id":"resp-2"');
        expect(modelRequests).toHaveLength(2);
        expect(await modelRequests[1]?.json()).toMatchObject({ previous_response_id: "resp-1" });
        expect(modelRequests[0]?.headers.get(CODEX_RESPONSES_WEBSOCKET_SESSION_HEADER)).toBe(
          modelRequests[1]?.headers.get(CODEX_RESPONSES_WEBSOCKET_SESSION_HEADER),
        );
      }
      expect(catalogCalls).toBe(1);
      expect(connector).toHaveBeenCalledTimes(1);
      expect(httpFetch).not.toHaveBeenCalled();
    } finally {
      await client.closeResponsesWebSocketSession?.("relay-session");
      await bridge.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("keeps the native Codex envelope when no model is available to the key", async () => {
    const app = buildApp(
      record(),
      undefined,
      () => lanes,
      () => null,
    );

    const res = await app.request("/v1/models?client_version=0.145.0", { headers: AUTH });

    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toBeNull();
    expect(await res.json()).toEqual({ models: [] });
  });

  it("keeps the OpenAI model-list envelope when client_version is absent", async () => {
    const codexModels = vi.fn(
      (): OpenAICodexModelsResult => ({
        models: [{ slug: "gpt-5.6-sol" } as CodexModelInfo],
        etag: '"helm-codex-test"',
      }),
    );
    const res = await buildApp(
      record({ allow_custom_model: true }),
      undefined,
      () => lanes,
      codexModels,
    ).request("/v1/models", { headers: AUTH });

    expect(((await res.json()) as ModelsList).object).toBe("list");
    expect(codexModels).not.toHaveBeenCalled();
  });

  it("retrieve: GET /v1/models/:id returns one model", async () => {
    const res = await buildApp(record()).request("/v1/models/balanced", { headers: AUTH });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { id: string }).id).toBe("balanced");
  });

  it("caches the listing per caps within TTL (rebuild skipped on repeat hits)", async () => {
    // A misbehaving client hammering /v1/models must not re-run buildModelsList each
    // time. Probe via the lanes thunk: cache hits never touch it.
    const lanesSpy = vi.fn(() => lanes);
    const app = buildApp(record(), undefined, lanesSpy);
    for (let i = 0; i < 5; i++) {
      const res = await app.request("/v1/models", { headers: AUTH });
      expect(res.status).toBe(200);
    }
    expect(lanesSpy).toHaveBeenCalledTimes(1);
  });

  it("retrieve: unknown/forbidden id -> structured error (OpenAI envelope)", async () => {
    // A normal key cannot see concrete aliases, so this id is not in its listing.
    const res = await buildApp(record()).request("/v1/models/deepseek%2Fpro", { headers: AUTH });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { type: string; trace_id: string } };
    expect(body.error.trace_id.length).toBeGreaterThan(0);
  });
});

describe("client-scoped discovery", () => {
  const allAliases = ["openai/gpt-6.1-sol", "anthropic/claude-opus-5", "xai/grok-4.5"];
  const agents = {
    codex: "Codex Desktop/0.162.0",
    claude: "claude-cli/2.1.296 (external, cli)",
    grok: "grok-shell/1.0.52",
  };
  const policy = { allowed_clients: ["codex_app", "claude_cli", "grok_cli"] as const };
  const restricted = () =>
    record({
      allow_custom_model: true,
      client_policy: { allowed_clients: [...policy.allowed_clients] },
    });
  it("isolates cached lists by actual client, handles detail, and immediately restores unrestricted discovery", async () => {
    const rec = restricted();
    const app = buildApp(rec, () => allAliases);
    for (const [ua, expected] of [
      [agents.codex, allAliases[0]],
      [agents.claude, allAliases[1]],
      [agents.grok, allAliases[2]],
      [agents.codex, allAliases[0]],
    ] as const) {
      const response = await app.request("/v1/models", { headers: { ...AUTH, "User-Agent": ua } });
      expect(((await response.json()) as ModelsList).data.map((m) => m.id)).toEqual([
        "economy",
        "balanced",
        "auto",
        expected,
      ]);
      expect(response.headers.get("cache-control")).toContain("no-store");
    }
    expect(
      (
        await app.request("/v1/models/anthropic%2Fclaude-opus-5", {
          headers: { ...AUTH, "User-Agent": agents.codex },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request("/v1/models/openai%2Fgpt-6.1-sol", {
          headers: { ...AUTH, "User-Agent": agents.codex },
        })
      ).status,
    ).toBe(200);
    rec.client_policy = null;
    const response = await app.request("/v1/models", {
      headers: { ...AUTH, "User-Agent": agents.codex },
    });
    expect(
      ((await response.json()) as ModelsList).data
        .filter((m) => m.type === "model")
        .map((m) => m.id),
    ).toEqual(expect.arrayContaining(allAliases));
  });
  it("does not rebuild wire model mappings for unrestricted discovery", async () => {
    const names = vi.fn(() => new Map<string, string>());
    const app = buildApp(
      record({ allow_custom_model: true }),
      () => allAliases,
      () => lanes,
      undefined,
      undefined,
      names,
    );
    await app.request("/v1/models", { headers: AUTH });
    await app.request("/v1/models", { headers: AUTH });
    expect(names).not.toHaveBeenCalled();
  });
  it("honors existing caps, rejects unknown clients, and resolves live wire model names", async () => {
    const rec = restricted();
    rec.blocked_models = ["openai/*"];
    const names = new Map([["relay/fast", "anthropic/claude-opus-5"]]);
    const app = buildApp(
      rec,
      () => [...allAliases, "relay/fast"],
      () => lanes,
      undefined,
      undefined,
      () => names,
    );
    const headers = { ...AUTH, "User-Agent": agents.codex };
    const ids = async () =>
      ((await (await app.request("/v1/models", { headers })).json()) as ModelsList).data.map(
        (m) => m.id,
      );
    expect(await ids()).toEqual(["economy", "balanced", "auto"]);
    names.set("relay/fast", "gpt-6.1-sol");
    expect(await ids()).toEqual(["economy", "balanced", "auto", "relay/fast"]);
    rec.allow_custom_model = false;
    expect(await ids()).toEqual(["economy", "balanced", "auto"]);
    rec.allowed_lanes = [];
    expect(await ids()).toEqual([]);
    expect((await app.request("/v1/models", { headers: AUTH })).status).toBe(403);
  });
  it("narrows native Codex discovery and records the filtered ETag, without leaking through client_version", async () => {
    const codexModels = vi.fn(() => ({
      models: [{ slug: "gpt-6.1-sol" }, { slug: "claude-opus-5" }] as CodexModelInfo[],
      etag: '"all-models"',
    }));
    const tracker = vi.fn();
    const app = buildApp(
      restricted(),
      () => allAliases,
      () => lanes,
      codexModels,
      tracker,
    );
    const response = await app.request("/v1/models?client_version=0.162.0", {
      headers: { ...AUTH, "User-Agent": agents.codex },
    });
    expect(await response.json()).toEqual({ models: [{ slug: "gpt-6.1-sol" }] });
    expect(response.headers.get("etag")).not.toBe('"all-models"');
    expect(tracker).toHaveBeenCalledWith("k1", "0.162.0", response.headers.get("etag"));
    codexModels.mockClear();
    const other = await app.request("/v1/models?client_version=0.162.0", {
      headers: { ...AUTH, "User-Agent": agents.claude },
    });
    expect(await other.json()).toEqual({ models: [] });
    expect(codexModels).not.toHaveBeenCalled();
  });
});

it("filters family lane lists and details while retaining generic fallback lanes even without custom model permission", async () => {
  const familyConfig = parseLanesConfig({
    balanced: { primary: "anthropic/claude-opus-5", fallback: ["openai/gpt-6.1-sol"] },
    "claude-opus": { primary: "anthropic/claude-opus-5", fallback: ["balanced"] },
    "gpt-6.1-sol": { primary: "openai/gpt-6.1-sol", fallback: ["balanced"] },
    grok: { primary: "xai/grok-4.5", fallback: [] },
  });
  const before = JSON.stringify(familyConfig);
  const rec = record({
    client_policy: { allowed_clients: ["codex_app", "claude_cli", "grok_cli"] },
  });
  const app = buildApp(
    rec,
    () => ["anthropic/claude-opus-5", "openai/gpt-6.1-sol", "xai/grok-4.5"],
    () => familyConfig,
  );
  for (const [ua, family] of [
    ["Codex Desktop/0.162.0", "gpt-6.1-sol"],
    ["claude-cli/2.1.296 (external, cli)", "claude-opus"],
    ["grok-shell/1.0.52", "grok"],
    ["Codex Desktop/0.162.0", "gpt-6.1-sol"],
  ] as const) {
    const headers = { ...AUTH, "User-Agent": ua };
    const response = await app.request("/v1/models", { headers });
    expect(((await response.json()) as ModelsList).data.map((m) => m.id)).toEqual([
      "balanced",
      family,
      "auto",
    ]);
    expect((await app.request("/v1/models/" + family, { headers })).status).toBe(200);
    if (family !== "claude-opus")
      expect((await app.request("/v1/models/claude-opus", { headers })).status).toBe(400);
  }
  rec.client_policy = null;
  expect(
    ((await (await app.request("/v1/models", { headers: AUTH })).json()) as ModelsList).data.map(
      (m) => m.id,
    ),
  ).toEqual(["balanced", "claude-opus", "gpt-6.1-sol", "grok", "auto"]);
  expect(JSON.stringify(familyConfig)).toBe(before);
});
