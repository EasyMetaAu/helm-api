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
    expect(models).toHaveLength(43);
    expect(mediaAliases).toEqual(
      expect.arrayContaining([
        "ark/seedream-5.5",
        "bailian/happywan",
        "bailian/qwen-audio-3.0-tts-flash",
        "bailian/minimax-speech-2.8-hd",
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

describe("Codex lane catalog", () => {
  const path = "/v1/models?client_version=0.179.0";
  const headers = { ...AUTH, "User-Agent": "Codex Desktop/0.179.0" };
  const key = () =>
    record({
      allow_custom_model: true,
      client_policy: { allowed_clients: ["codex_app", "codex_cli"] },
    });
  const enabled = { primary: "home/qwen", show_in_codex: true };
  const reference = catalog.get("deepseek/pro");
  if (!reference) throw new Error("missing test capabilities");
  const base = reference;
  function setup(rec = key(), upstream: OpenAICodexModelsResult | null = null) {
    const config = parseLanesConfig({
      "local-qwen": enabled,
      balanced: { primary: "deepseek/pro" },
      "claude-only": enabled,
    });
    const local = config["local-qwen"];
    if (!local) throw new Error("missing test lane");
    const models = new Map(catalog);
    models.set("home/qwen", {
      ...base,
      modelKey: "home/qwen",
      capabilities: {
        ...base.capabilities,
        maxContextTokens: 131072,
        maxOutputTokens: 32000,
        supportsVision: true,
      },
    });
    const app = createApp({ logger: { log: () => {} } });
    app.use(
      "/v1/models",
      authMiddleware({
        keyStore: { getByHash: async () => rec },
        enforceClientPolicy: true,
        log: () => {},
      }),
    );
    const track = vi.fn();
    registerModelsRoute(app, {
      lanes: () => config,
      catalog: models,
      providerAliases: [...providerAliases, "home/qwen"],
      codexModels: () => upstream,
      onCodexModelsListed: track,
    });
    const read = async (ua = headers["User-Agent"]) => {
      const res = await app.request(path, { headers: { ...headers, "User-Agent": ua } });
      expect(res.status).toBe(200);
      return {
        etag: res.headers.get("etag"),
        models: ((await res.json()) as OpenAICodexModelsResult).models,
      };
    };
    return { app, config, local, read, track, models };
  }

  it("offers only shared explicit Codex effort levels within key and lane limits", async () => {
    const rec = key();
    const { read, local, models } = setup(rec);
    const caps = models.get("home/qwen")?.capabilities;
    if (!caps) throw new Error("missing test capabilities");
    caps.reasoningEffort = undefined;
    const before = await read();
    expect(before.models[0]?.supported_reasoning_levels).toEqual([]);
    caps.reasoningEffort = {
      openaiReasoning: { supported: true, levels: ["high", "none", "low", "medium"] },
    };
    const all = await read();
    expect(all.etag).not.toBe(before.etag);
    expect(all.models[0]?.supported_reasoning_levels.map((x) => x.effort)).toEqual([
      "none",
      "low",
      "medium",
      "high",
    ]);
    expect(all.models[0]?.default_reasoning_level).toBe("medium");
    expect(await read("codex_cli_rs/0.177.3")).toEqual(all);
    rec.max_reasoning_effort = "low";
    const limited = await read();
    expect(limited.models[0]?.supported_reasoning_levels.map((x) => x.effort)).toEqual([
      "none",
      "low",
    ]);
    expect(limited.models[0]?.default_reasoning_level).toBe("low");
    rec.max_reasoning_effort = null;
    local.fallback = ["balanced"];
    models.set("deepseek/pro", {
      ...base,
      capabilities: {
        ...base.capabilities,
        reasoningEffort: {
          openaiReasoning: {
            supported: true,
            levels: ["low", "medium", "high"],
            map: { high: "medium" },
          },
        },
      },
    });
    expect((await read()).models[0]?.supported_reasoning_levels.map((x) => x.effort)).toEqual([
      "low",
      "medium",
    ]);
    local.reasoning_effort = "high";
    expect((await read()).models[0]?.supported_reasoning_levels).toEqual([]);
    delete local.reasoning_effort;
    models.set("deepseek/pro", {
      ...base,
      capabilities: { ...base.capabilities, reasoningEffort: undefined },
    });
    expect((await read()).models[0]?.supported_reasoning_levels).toEqual([]);
  });

  it("serves opted-in lanes without OAuth for both clients and follows capability and lane edits", async () => {
    const { read, local, models, track } = setup();
    const first = await read();
    expect(first.models).toMatchObject([
      {
        slug: "local-qwen",
        display_name: "local-qwen",
        // Both Codex clients reject the entire catalog without an instruction source.
        base_instructions: expect.stringMatching(/\S/),
        visibility: "list",
        supported_in_api: true,
        context_window: 131072,
        max_context_window: 131072,
        effective_context_window_percent: 95,
        auto_compact_token_limit: 117964,
        input_modalities: ["text", "image"],
      },
    ]);
    expect(JSON.stringify(first.models)).not.toContain("home/qwen");
    expect(first.etag).toBeTruthy();
    expect(track).toHaveBeenCalledWith("k1", "0.179.0", first.etag);
    expect(await read("codex_cli_rs/0.177.3")).toEqual(first);
    local.fallback = ["balanced"];
    const next = await read();
    expect(next.models[0]).toMatchObject({
      context_window: 128000,
      max_context_window: 128000,
      auto_compact_token_limit: 115200,
      input_modalities: ["text"],
    });
    expect(next.etag).not.toBe(first.etag);
    models.set("deepseek/pro", {
      ...base,
      capabilities: { ...base.capabilities, maxContextTokens: 65536 },
    });
    expect((await read()).models[0]?.context_window).toBe(65536);
    local.show_in_codex = false;
    expect((await read()).models).toEqual([]);
  });

  it("only publishes opted-in lanes to Claude Code discovery and respects client and lane grants", async () => {
    const rec = key();
    rec.client_policy = { allowed_clients: ["claude_cli"] };
    const { app, local, config } = setup(rec);
    const claude = {
      ...AUTH,
      "user-agent": "claude-code/2.1.346",
      "anthropic-version": "2023-06-01",
    };
    const get = () => app.request("/v1/models?limit=1000", { headers: claude });
    const entries = async (response: Response) =>
      ((await response.json()) as { data: { id: string }[] }).data;
    expect((await get()).status).toBe(200);
    expect(await entries(await get())).toEqual([]);
    local.show_in_claude = true;
    local.show_in_codex = false;
    const response = await get();
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await entries(response)).toMatchObject([
      {
        id: "helm-claude/local-qwen",
        display_name: "local-qwen",
        description: expect.stringContaining("131072"),
      },
    ]);
    expect((await app.request("/v1/models", { headers: claude })).status).toBe(403);
    rec.allowed_lanes = [];
    expect(await entries(await get())).toEqual([]);
    rec.client_policy = { allowed_clients: ["codex_cli"] };
    expect((await get()).status).toBe(403);
    rec.client_policy = null;
    rec.allowed_lanes = null;
    expect(await entries(await get())).toHaveLength(1);
    rec.blocked_models = ["helm-claude/*"];
    expect(await entries(await get())).toEqual([]);
    rec.blocked_models = null;
    expect(
      (await entries(await app.request("/v1/models", { headers: AUTH }))).some(
        (m: { id: string }) => m.id.startsWith("helm-claude/"),
      ),
    ).toBe(false);
    config["helm-claude/local-qwen"] = { ...local, show_in_claude: false };
    expect(await entries(await get())).toEqual([]);
  });

  it("uses execution targets including bare fallbacks, missing providers and image name collisions", async () => {
    const config = parseLanesConfig({ "local-qwen": { ...enabled, fallback: ["bare"] } });
    const app = createApp({ logger: { log: () => {} } });
    app.use(
      "/v1/models",
      authMiddleware({
        keyStore: { getByHash: async () => key() },
        enforceClientPolicy: true,
        log: () => {},
      }),
    );
    let image = false;
    const candidates = new Map<string, CatalogEntry | null>([
      ["bare", { ...base, capabilities: { ...base.capabilities, maxContextTokens: 32768 } }],
      ["home/qwen", base],
    ]);
    registerModelsRoute(app, {
      lanes: () => config,
      catalog,
      providerAliases: ["home/qwen"],
      codexModels: () => null,
      pickerCandidate: (id) => candidates.get(id),
      isImageModel: () => image,
    });
    const get = async () =>
      ((await (await app.request(path, { headers })).json()) as OpenAICodexModelsResult).models;
    expect((await get())[0]?.context_window).toBe(32768);
    candidates.set("bare", null);
    expect(await get()).toEqual([]);
    candidates.delete("bare");
    expect((await get())[0]?.context_window).toBe(128000);
    image = true;
    expect(await get()).toEqual([]);
    image = false;
    candidates.clear();
    expect(await get()).toEqual([]);
  });

  it("also serves keys without a client policy using only the lane name", async () => {
    const rec = record({ allow_custom_model: true });
    const { read, config } = setup(rec);
    delete config["claude-only"];
    expect((await read()).models.map((m) => m.slug)).toEqual(["local-qwen"]);
  });

  it("requires explicit routing permission and excludes blocked or unsupported candidates", async () => {
    const rec = key();
    const { read, local, models } = setup(rec);
    rec.allow_custom_model = false;
    expect((await read()).models).toEqual([]);
    rec.allowed_lanes = ["local-qwen"];
    expect((await read()).models).toHaveLength(1);
    rec.blocked_models = ["home/qwen"];
    expect((await read()).models).toEqual([]);
    local.fallback = ["balanced"];
    expect((await read()).models[0]?.context_window).toBe(128000);
    rec.blocked_models = null;
    rec.allow_custom_model = true;
    rec.allowed_lanes = [];
    expect((await read()).models).toEqual([]);
    rec.allowed_lanes = null;
    for (const patch of [
      { maxContextTokens: 0 },
      { supportsTools: false },
      { supportsStreaming: false },
    ]) {
      models.set("home/qwen", { ...base, capabilities: { ...base.capabilities, ...patch } });
      expect((await read()).models).toEqual([]);
    }
    models.delete("home/qwen");
    expect((await read()).models).toEqual([]);
  });

  it("keeps original entries and ETag when disabled, and replaces a colliding slug with lane limits", async () => {
    const native = { slug: "gpt-existing", context_window: 272000 } as CodexModelInfo;
    const { read, config, local } = setup(key(), { models: [native], etag: '"native"' });
    expect((await read()).models.map((m) => m.slug)).toEqual(["gpt-existing", "local-qwen"]);
    delete config["local-qwen"];
    expect(await read()).toEqual({ models: [native], etag: '"native"' });
    config["gpt-existing"] = local;
    expect((await read()).models).toMatchObject([{ slug: "gpt-existing", context_window: 131072 }]);
  });
});
