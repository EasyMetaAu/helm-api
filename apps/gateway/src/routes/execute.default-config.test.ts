import { fileURLToPath } from "node:url";
import type {
  CircuitBreaker,
  ExecutionPlan,
  LanesConfig,
  ProviderClient,
  ProviderRegistry,
} from "@helm/core";
import {
  createCircuitBreaker,
  createProviderRegistry,
  DEFAULT_LANES,
  loadConfig,
  loadRuntimeCatalog,
  parseLanesConfig,
  resolveModelAlias,
  routeRequest,
  toRegistryProviders,
} from "@helm/core";
import {
  type CatalogEntry,
  createNativePassthroughCarrier,
  type InternalRequest,
  nativePassthroughBody,
} from "@helm/shared";
import { describe, expect, it, vi } from "vitest";
import { createExecute } from "./execute.js";

// execute.default-config — PROVES the capability filter + cost path FIRE on the
// SHIPPED default config (config/*.yaml + the checked-in generated catalog).
// The lane candidate ALIAS is the catalog/pricing modelKey AND the breaker key;
// the resolved `provider_model` (a possibly-different bare upstream id, see
// fix-upstream-model-id 2026-05-31) is only sent on the wire. The generated
// catalog is keyed by the alias, so a lookup by the candidate alias resolves and:
//   • a json-incapable `*/auto` candidate is PRUNED with a skip_reason and the
//     chain lands on a json-capable model;
//   • a chain of ONLY json-incapable candidates → capability_unsatisfiable;
//   • a served attempt records a non-null cost_usd from the aligned pricing.
//
// This is an INTEGRATION test over the real loaders (loadConfig + loadRuntime
// Catalog + the same registry wiring server.ts builds), driving the production
// `createExecute` with a stub upstream — so the assertions reflect the bytes a
// deployment actually ships, not synthetic fixtures.

const CONFIG_DIR = fileURLToPath(new URL("../../../../config", import.meta.url));

// Load the shipped catalog + lanes + providers exactly as buildServer does.
const catalog: Map<string, CatalogEntry> = loadRuntimeCatalog({ configDir: CONFIG_DIR });
// env:{} so no env override; we only need providers[] + lanes shape, not creds.
const config = loadConfig({ configDir: CONFIG_DIR, env: {} });
const lanes: LanesConfig = config.lanes ?? parseLanesConfig(DEFAULT_LANES);

// Mirror server.ts buildRegistry: explicit per-model providers + back-fill of
// any remaining lane alias against the primary (provider_model === alias). With
// the aligned config every lane candidate is an explicit alias, so back-fill is
// effectively empty — but we keep the logic so the test tracks production.
function buildRegistry(): ProviderRegistry {
  const explicit = toRegistryProviders(
    config.providers.filter((p) => p.models.length > 0),
    { fallbackBaseUrl: "http://mock" },
  );
  const mapped = new Set<string>();
  for (const p of explicit) for (const m of p.models) mapped.add(m.alias);
  const backfill = new Set<string>();
  for (const [, lane] of Object.entries(lanes)) {
    for (const el of [lane.primary, ...lane.fallback]) {
      if (!Object.hasOwn(lanes, el) && !mapped.has(el)) backfill.add(el);
    }
  }
  const cfgs = [...explicit];
  const first = config.providers[0];
  if (first && backfill.size > 0) {
    cfgs.push({
      name: first.name,
      base_url: first.base_url ?? "http://mock",
      api_key_env: first.api_key_env,
      models: [...backfill].map((alias) => ({ alias, provider_model: alias })),
    });
  }
  return createProviderRegistry(cfgs);
}

// Chain expansion identical to route-request.expandChain (recursive, deduped,
// cycle-safe) so the test exercises the real shipped lane chains.
function expandChain(laneName: string): string[] {
  const chain: string[] = [];
  const seen = new Set<string>();
  const push = (alias: string) => {
    if (!seen.has(alias)) {
      seen.add(alias);
      chain.push(alias);
    }
  };
  const visit = (name: string, visited: Set<string>) => {
    if (visited.has(name)) return;
    visited.add(name);
    const lane = lanes[name];
    if (lane === undefined) {
      push(name);
      return;
    }
    for (const el of [lane.primary, ...lane.fallback]) {
      if (Object.hasOwn(lanes, el)) visit(el, visited);
      else push(el);
    }
  };
  visit(laneName, new Set<string>());
  return chain;
}

function req(over: Partial<InternalRequest> = {}): InternalRequest {
  return {
    request_id: "req-default-config",
    protocol: "openai_chat",
    account_id: "acct",
    api_key_id: "k1",
    user_id: null,
    org_id: null,
    requested_model: "auto",
    messages: [{ role: "user", content: "hello" }],
    tools: null,
    response_format: null,
    attachments: null,
    max_tokens: null,
    stream: false,
    metadata: {
      conversation_id: null,
      thread_id: null,
      resource_id: null,
      project_id: null,
      memory_mode: "off",
    },
    ...over,
  };
}

function plan(chain: string[]): ExecutionPlan {
  return { selected_lane: "json", candidate_chain: chain, explicit_model: null };
}

function breaker(): CircuitBreaker {
  return createCircuitBreaker({ config: { failureThreshold: 5, cooldownMs: 1000 }, now: () => 0 });
}

function clock() {
  let t = 0;
  return () => (t += 10);
}

// A stub upstream that echoes a fixed usage so cost can be derived from the
// aligned pricing catalog. Records which provider_model it was asked to run.
function stubProvider(): { client: ProviderClient; calls: string[] } {
  const calls: string[] = [];
  const client = {
    chatCompletion: vi.fn(async (body: Record<string, unknown>) => {
      calls.push(String(body.model));
      return {
        id: "chatcmpl-stub",
        object: "chat.completion",
        model: body.model,
        choices: [
          { index: 0, message: { role: "assistant", content: "{}" }, finish_reason: "stop" },
        ],
        usage: { prompt_tokens: 1000, completion_tokens: 500 },
      };
    }),
    chatCompletionStream: vi.fn(),
  } as unknown as ProviderClient;
  return { client, calls };
}

function providerClients(client: ProviderClient): Map<string, ProviderClient> {
  return new Map(config.providers.map((p) => [p.name, client]));
}

describe("Bailian Beijing Chat", () => {
  const registry = buildRegistry();
  const plus = "bailian/qwen3.7-plus";
  const max = "bailian/qwen4-max";
  const flash = "bailian/qwen3.8-flash";
  function run(
    input: Partial<InternalRequest>,
    provider: ProviderClient,
    allow = true,
    degrade = false,
  ) {
    const classify = vi.fn(() => {
      throw new Error("Pinned model must not classify");
    });
    const execute = createExecute({
      defaultProvider: stubProvider().client,
      providers: new Map([["bailian-text", provider]]),
      registry,
      breaker: breaker(),
      catalog,
      now: clock(),
      signal: new AbortController().signal,
    });
    return routeRequest(
      req(input),
      {
        lanes,
        modelAliases: config.model_aliases,
        policies: { policies: [] },
        isKnownModel: (name) => registry.resolve(name).ok,
        isExplicitOnlyModel: (name) => catalog.get(name)?.capabilities.explicitOnly === true,
        classify,
        execute,
        now: () => new Date(),
        log: vi.fn(),
      },
      {
        allowCustomModel: allow,
        keyCaps: { allowedLanes: null, degradeLane: degrade ? "economy" : null },
      },
    );
  }

  it.each([
    max,
    plus,
    flash,
  ])("pins %s even when a lane would otherwise be forced", async (requested_model) => {
    const { client, calls } = stubProvider();
    for (const [allow, degrade] of [
      [false, false],
      [true, true],
    ] as const) {
      const out = await run({ requested_model }, client, allow, degrade);
      expect(out.decision.provider_attempts).toHaveLength(0);
      expect(out.decision.final.status).not.toBe("ok");
    }
    expect(calls).toEqual([]);
  });

  it.each([
    max,
    plus,
    flash,
  ])("sends only %s with native thinking, tools, images and JSON", async (requested_model) => {
    for (const enabled of [false, true, undefined]) {
      const { client, calls } = stubProvider();
      const tools = [
        { type: "function", function: { name: "lookup", parameters: { type: "object" } } },
      ];
      const response_format = enabled
        ? {
            type: "json_schema",
            json_schema: { name: "answer", strict: true, schema: { type: "object" } },
          }
        : { type: "json_object" };
      const out = await run(
        {
          requested_model,
          enable_thinking: enabled,
          tools,
          response_format,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: "Return JSON" },
                { type: "image", url: "https://example.org/image.jpg" },
              ],
            },
          ],
        },
        client,
      );
      expect(calls).toEqual([requested_model.slice(8)]);
      const wire = vi.mocked(client.chatCompletion).mock.calls[0]?.[0];
      expect(wire).toMatchObject({
        tools,
        response_format,
        messages: [{ content: [{ type: "text" }, { type: "image_url" }] }],
      });
      if (enabled === undefined) expect(wire).not.toHaveProperty("enable_thinking");
      else expect(wire?.enable_thinking).toBe(enabled);
      expect(out.decision.final.model_alias).toBe(requested_model);
      expect(out.decision.provider_attempts).toHaveLength(1);
      expect(out.decision.cost_breakdown.completion_usd).toBeCloseTo(
        ((requested_model === max ? 25000 : requested_model === plus ? 6000 : 2150) *
          0.1489915510209763) /
          1e6,
        12,
      );
    }
  });

  it("does not retry a failed pin on a lane or the default provider", async () => {
    const { client } = stubProvider();
    vi.mocked(client.chatCompletion).mockRejectedValue(new Error("unavailable"));
    const out = await run({ requested_model: flash }, client);
    expect(out.decision.lane.candidate_chain).toEqual([flash]);
    expect(out.decision.final.status).toBe("error");
    expect(out.decision.fallback_count).toBe(0);
    expect(client.chatCompletion).toHaveBeenCalledTimes(1);
  });

  it.each([
    max,
    plus,
    flash,
  ])("streams a tool call and the final usage frame and maps none to off for %s", async (requested_model) => {
    const sent: Record<string, unknown>[] = [];
    const provider: ProviderClient = {
      chatCompletion: vi.fn(),
      chatCompletionStream: async function* (body) {
        sent.push(body);
        yield 'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"t1","type":"function","function":{"name":"lookup","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n\n';
        yield 'data: {"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":8,"prompt_tokens_details":{"cached_tokens":10}}}\n\n';
        yield "data: [DONE]\n\n";
      },
    };
    const out = await run(
      {
        requested_model,
        stream: true,
        reasoning_effort: "none",
        tools: [{ type: "function", function: { name: "lookup" } }],
      },
      provider,
    );
    let text = "";
    if (out.stream) for await (const chunk of out.stream) text += chunk;
    expect(sent).toMatchObject([
      {
        model: requested_model.slice(8),
        enable_thinking: false,
        stream: true,
        stream_options: { include_usage: true },
      },
    ]);
    expect(sent[0]).not.toHaveProperty("reasoning_effort");
    expect(text).toContain("lookup");
    expect(text).toContain('"cached_tokens":10');
    expect(text).toContain("[DONE]");
  });
});

describe("default config activates capability filter + cost (alias-namespace alignment)", () => {
  it.each([
    ["claude-opus-5-5", "anthropic_messages", "opus"],
    ["anthropic/claude-opus-5-5", "openai_chat", "opus"],
    ["claude-opus-5.5[1m]", "openai_responses", "opus"],
    ["claude-opus", "anthropic_messages", "opus"],
    ["claude-sonnet-5-5", "anthropic_messages", "sonnet"],
    ["anthropic/claude-sonnet-5-5", "openai_chat", "sonnet"],
    ["zenmux-anthropic/claude-sonnet-5.5", "openai_responses", "sonnet"],
    ["claude-sonnet-5-6", "anthropic_messages", "sonnet"],
    ["claude-sonnet", "anthropic_messages", "sonnet"],
  ] as const)("sends only the current wire model for %s on %s", async (requested_model, protocol, family) => {
    const { client, calls } = stubProvider();
    const model = `claude-${family}-5-6`;
    const alias = `anthropic/${model}`;
    client.nativeProtocolProfile = "anthropic_messages";
    client.nativePassthrough = async (request) => {
      calls.push(String(nativePassthroughBody(request).model));
      return {
        id: "m",
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: "ok" }],
        usage: { input_tokens: 1000, output_tokens: 500 },
      };
    };
    const native_request =
      protocol === "anthropic_messages"
        ? createNativePassthroughCarrier({
            protocol,
            body: {
              model: requested_model,
              max_tokens: 32,
              messages: [{ role: "user", content: "hello" }],
            },
            headers: { "user-agent": "claude-cli/2.1.351 (external, cli)" },
          })
        : undefined;
    const execute = createExecute({
      defaultProvider: client,
      providers: new Map([["anthropic", client]]),
      registry: buildRegistry(),
      knownOAuthPrefixes: new Set(["anthropic"]),
      oauthAliases: () => new Set([alias]),
      nativeProtocolPassthroughEnabled: () => true,
      oauthProviderProtocols: new Map([
        [
          "anthropic",
          {
            targetProviderProtocol: "anthropic_messages",
            providerRequiresCompatibilityRewrite: false,
          },
        ],
      ]),
      breaker: breaker(),
      catalog,
      now: clock(),
      signal: new AbortController().signal,
    });
    const out = await routeRequest(
      req({ requested_model, protocol, native_request }),
      {
        lanes,
        modelAliases: config.model_aliases,
        policies: { policies: [] },
        isKnownModel: (name) => name.includes("/"),
        classify: vi.fn(),
        execute,
        now: () => new Date(),
        log: vi.fn(),
      },
      { allowCustomModel: true },
    );
    expect(calls).toEqual([model]);
    expect(out.decision.lane.selected_lane).toBe(`claude-${family}`);
    if (native_request) expect(out.decision.provider_attempts[0]?.passthrough_used).toBe(true);
    expect(out.decision.final.model_alias).toBe(alias);
    expect(out.decision.cost_breakdown.completion_usd).toBeCloseTo(
      family === "opus" ? 0.014 : 0.007,
      6,
    );
  });

  it("honors the account wire mapping without a gateway-wide model ban", async () => {
    const { client, calls } = stubProvider();
    const execute = createExecute({
      defaultProvider: client,
      providers: new Map([["anthropic", client]]),
      registry: buildRegistry(),
      knownOAuthPrefixes: new Set(["anthropic"]),
      oauthAliases: () => new Set(["anthropic/configured", "anthropic/claude-opus-5-6"]),
      oauthWireModels: () => new Map([["anthropic/configured", "claude-opus-5-5"]]),
      breaker: breaker(),
      catalog,
      now: clock(),
      signal: new AbortController().signal,
    });
    await execute(plan(["anthropic/configured", "anthropic/claude-opus-5-6"]), req());
    expect(calls).toEqual(["claude-opus-5-5"]);
  });

  it.each([
    "gpt-astra",
    "gpt-sol",
    "gpt-terra",
    "gpt-luna",
  ])("the shipped %s model lane preserves the Codex client's reasoning effort", (lane) => {
    expect(lanes[lane]?.reasoning_effort).toBeUndefined();
  });

  it.each([
    "gpt-6.1-sol",
    "gpt-6.1-terra",
    "gpt-6-luna",
  ])("routes shipped %s aliases and registers its official upstream", (model) => {
    const laneNames: Record<string, string> = {
      "gpt-6.1-sol": "gpt-sol",
      "gpt-6.1-terra": "gpt-terra",
      "gpt-6-luna": "gpt-luna",
    };
    const lane = laneNames[model];
    if (!lane) throw new Error(`Missing lane mapping for ${model}`);
    expect(lanes[lane]?.primary).toBe(`openai-codex/${model}`);
    expect(lanes[lane]?.reasoning_effort).toBeUndefined();
    expect(expandChain(lane)[1]).toBe("deepseek-responses/deepseek-flash");
    for (const alias of [
      model,
      `${model}-2026-09-25`,
      `openai.${model}`,
      `openai.${model}-2026-09-25`,
    ]) {
      expect(resolveModelAlias(alias, config.model_aliases)).toBe(lane);
    }
    expect(
      config.providers.find(
        (provider) => provider.name === (model !== "gpt-6-luna" ? "openai-responses" : "openai"),
      )?.models,
    ).toContainEqual({
      alias: `openai/${model}`,
      provider_model: model,
    });
  });

  it("registers GPT-6.1 Terra on Responses for tool-capable requests", () => {
    const target = buildRegistry().resolve("openai/gpt-6.1-terra");
    expect(target).toMatchObject({
      ok: true,
      value: {
        providerName: "openai-responses",
        providerModel: "gpt-6.1-terra",
        targetProviderProtocol: "openai_responses",
        apiKeyEnv: "OPENAI_API_KEY",
      },
    });
  });

  it("sanity: the shipped catalog is keyed by the SAME provider/model aliases the lanes use", () => {
    // Pre-alignment these were absent (lane aliases like `cheap_model` had no
    // catalog entry). Now every lane candidate alias resolves in the catalog.
    expect(catalog.get("deepseek/deepseek-v4-flash")?.capabilities.jsonOutput).toBe("object");
    expect(catalog.get("openrouter/deepseek-v4-flash")?.capabilities.jsonOutput).toBe("schema");
    expect(catalog.get("zenmux/auto")?.capabilities.jsonOutput).toBe("none");
    expect(catalog.get("openrouter/auto")?.capabilities.jsonOutput).toBe("none");
    expect(catalog.get("zenmux-vertex/gemini-3.5-flash")?.capabilities.supportsCachedContent).toBe(
      true,
    );
    // pricing is populated (so cost can be computed, not null).
    expect(catalog.get("deepseek/deepseek-v4-flash")?.pricing.inputPerMTokUsd).toBeGreaterThan(0);
  });

  it("PRUNES a json-incapable */auto candidate and lands on a json-capable model (skip_reason recorded)", async () => {
    const { client, calls } = stubProvider();
    const registry = buildRegistry();
    const execute = createExecute({
      defaultProvider: client,
      providers: providerClients(client),
      registry,
      breaker: breaker(),
      catalog,
      now: clock(),
      signal: new AbortController().signal,
    });

    // A chain that puts the json-INCAPABLE auto FIRST, then a json-capable model.
    // A needs_json request must SKIP the auto (skip_reason no_json_support) and
    // land on the capable model — proving the filter prunes on the real catalog.
    // The landing model is deepseek/deepseek-v4-pro (json-capable).
    const chain = ["zenmux/auto", "deepseek/deepseek-v4-pro"];
    const out = await execute(plan(chain), req({ response_format: { type: "json_object" } }));

    expect(out.attempts[0]?.alias).toBe("zenmux/auto");
    expect(out.attempts[0]?.skipped).toBe(true);
    expect(out.attempts[0]?.skip_reason).toBe("no_json_support");
    expect(out.final.status).toBe("ok");
    if (out.final.status === "ok") expect(out.final.alias).toBe("deepseek/deepseek-v4-pro");
    // The pruned auto must NEVER have been invoked upstream. The upstream `model`
    // is the RESOLVED bare provider_model (`deepseek-v4-pro`), not the alias.
    expect(calls).toEqual(["deepseek-v4-pro"]);
  });

  it("prunes Grok from JSON requests before continuing the premium fallback chain", async () => {
    const { client, calls } = stubProvider();
    const execute = createExecute({
      defaultProvider: client,
      providers: providerClients(client),
      registry: buildRegistry(),
      breaker: breaker(),
      catalog,
      now: clock(),
      signal: new AbortController().signal,
    });

    const out = await execute(
      plan(["xai/grok-4.5", "openrouter/deepseek-v4-pro"]),
      req({ response_format: { type: "json_object" } }),
    );

    expect(out.attempts[0]).toMatchObject({
      alias: "xai/grok-4.5",
      skipped: true,
      skip_reason: "no_json_support",
    });
    expect(out.final.status).toBe("ok");
    if (out.final.status === "ok") {
      expect(out.final.alias).toBe("openrouter/deepseek-v4-pro");
    }
    expect(calls).toEqual(["deepseek/deepseek-v4-pro"]);
  });

  it.each([
    "grok-4.6",
    "grok-4.7",
    "grok-4.7-build-fast",
  ])("admits xAI %s OAuth agent requests with tools", async (model) => {
    const { client, calls } = stubProvider();
    const alias = `xai/${model}`;
    const execute = createExecute({
      defaultProvider: client,
      providers: new Map([["xai", client]]),
      registry: buildRegistry(),
      knownOAuthPrefixes: new Set(["xai"]),
      oauthAliases: () => new Set([alias]),
      oauthWireModels: () => new Map([[alias, model]]),
      xaiOAuthModels: () =>
        new Map([
          [
            alias,
            {
              id: model,
              model,
              apiBackend: "responses",
              contextWindow: 500_000,
              hidden: false,
              supportedInApi: true,
              supportsReasoningEffort: true,
              reasoningEfforts: [],
              streamToolCalls: true,
            },
          ],
        ]),
      breaker: breaker(),
      catalog,
      now: clock(),
      signal: new AbortController().signal,
    });

    const out = await execute(
      plan([alias]),
      req({ tools: [{ type: "function", function: { name: "run_terminal_command" } }] }),
    );

    expect(out.attempts[0]?.skipped).toBe(false);
    expect(out.final.status).toBe("ok");
    expect(calls).toEqual([model]);
  });

  it("fails open when the shipped Grok OAuth candidate is not connected", async () => {
    const { client, calls } = stubProvider();
    const execute = createExecute({
      defaultProvider: client,
      providers: providerClients(client),
      registry: buildRegistry(),
      breaker: breaker(),
      catalog,
      now: clock(),
      signal: new AbortController().signal,
      knownOAuthPrefixes: new Set(["xai"]),
      oauthAliases: () => new Set(),
    });

    const out = await execute(plan(["xai/grok-4.5", "openrouter/deepseek-v4-pro"]), req());

    expect(out.attempts[0]).toMatchObject({
      alias: "xai/grok-4.5",
      skipped: true,
      skip_reason: "provider_unavailable",
    });
    expect(out.final.status).toBe("ok");
    if (out.final.status === "ok") {
      expect(out.final.alias).toBe("openrouter/deepseek-v4-pro");
    }
    expect(calls).toEqual(["deepseek/deepseek-v4-pro"]);
  });

  // Regression for the prod incident (Codex json_schema → official DeepSeek 400 →
  // fallback). A strict json_schema request must PRUNE the json_object-only official
  // deepseek (jsonOutput:object → no_response_schema_support) and land on the cheap,
  // natively schema-capable openrouter mirror — never burning the 400 attempt.
  it("json_schema prunes json_object-only official deepseek and lands on the cheap openrouter mirror", async () => {
    const { client, calls } = stubProvider();
    const registry = buildRegistry();
    const execute = createExecute({
      defaultProvider: client,
      providers: providerClients(client),
      registry,
      breaker: breaker(),
      catalog,
      now: clock(),
      signal: new AbortController().signal,
    });

    // The json lane's first two candidates (config/lanes.yaml).
    const chain = ["deepseek/deepseek-v4-flash", "openrouter/deepseek-v4-flash"];
    const out = await execute(
      plan(chain),
      req({
        response_format: {
          type: "json_schema",
          json_schema: { name: "x", schema: { type: "object" }, strict: true },
        },
      }),
    );

    expect(out.attempts[0]?.alias).toBe("deepseek/deepseek-v4-flash");
    expect(out.attempts[0]?.skipped).toBe(true);
    expect(out.attempts[0]?.skip_reason).toBe("no_response_schema_support");
    expect(out.final.status).toBe("ok");
    if (out.final.status === "ok") expect(out.final.alias).toBe("openrouter/deepseek-v4-flash");
    // Official deepseek (bare `deepseek-v4-flash`) was NEVER invoked; only the openrouter
    // mirror ran (its provider_model is `deepseek/deepseek-v4-flash`).
    expect(calls).toEqual(["deepseek/deepseek-v4-flash"]);
  });

  // The other side of the tier: a plain json_object request stays on the cheapest
  // candidate (official deepseek serves json_object natively). No regression.
  it("json_object still lands cheaply on official deepseek (openrouter mirror not reached)", async () => {
    const { client, calls } = stubProvider();
    const registry = buildRegistry();
    const execute = createExecute({
      defaultProvider: client,
      providers: providerClients(client),
      registry,
      breaker: breaker(),
      catalog,
      now: clock(),
      signal: new AbortController().signal,
    });

    const chain = ["deepseek/deepseek-v4-flash", "openrouter/deepseek-v4-flash"];
    const out = await execute(plan(chain), req({ response_format: { type: "json_object" } }));

    expect(out.attempts[0]?.alias).toBe("deepseek/deepseek-v4-flash");
    expect(out.attempts[0]?.skipped).toBe(false);
    expect(out.final.status).toBe("ok");
    if (out.final.status === "ok") expect(out.final.alias).toBe("deepseek/deepseek-v4-flash");
    expect(calls).toEqual(["deepseek-v4-flash"]);
  });

  it("threads a captureUpstream sink to the served provider and surfaces it as outcome.upstreamRequest", async () => {
    // A stub that fires captureUpstream with the EXACT body it is about to POST — the
    // execute layer must collect that string into ExecuteOutcome.upstreamRequest, NOT
    // the pre-call stripInternal input (Codex P2: capture the real wire body).
    let fired: string | null = null;
    const client = {
      chatCompletion: vi.fn(
        async (body: Record<string, unknown>, opts?: { captureUpstream?: (b: string) => void }) => {
          fired = JSON.stringify(body);
          opts?.captureUpstream?.(fired);
          return {
            id: "chatcmpl-stub",
            choices: [
              { index: 0, message: { role: "assistant", content: "{}" }, finish_reason: "stop" },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1 },
          };
        },
      ),
      chatCompletionStream: vi.fn(),
    } as unknown as ProviderClient;
    const execute = createExecute({
      defaultProvider: client,
      providers: providerClients(client),
      registry: buildRegistry(),
      breaker: breaker(),
      catalog,
      now: clock(),
      signal: new AbortController().signal,
    });
    const out = await execute(plan(["deepseek/deepseek-v4-flash"]), req({}));
    expect(out.final.status).toBe("ok");
    expect(fired).not.toBeNull();
    // outcome carries the EXACT captured wire string …
    expect(out.upstreamRequest).toBe(fired);
    // … and it is the RESOLVED bare upstream model (post stripInternal), not the alias.
    expect(JSON.parse(out.upstreamRequest ?? "null").model).toBe("deepseek-v4-flash");
  });

  it("captures request-scoped upstream response metadata on the served attempt", async () => {
    const client = {
      chatCompletion: vi.fn(
        async (
          _body: Record<string, unknown>,
          opts?: { onResponseMeta?: (headers: Headers) => void },
        ) => {
          opts?.onResponseMeta?.(
            new Headers({
              "x-codex-turn-state": "turn-state-1",
              "openai-model": "gpt-5.6-sol",
              "x-request-id": "req-upstream-1",
            }),
          );
          return {
            id: "chatcmpl-meta",
            choices: [
              { index: 0, message: { role: "assistant", content: "{}" }, finish_reason: "stop" },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1 },
          };
        },
      ),
      chatCompletionStream: vi.fn(),
    } as unknown as ProviderClient;
    const execute = createExecute({
      defaultProvider: client,
      providers: providerClients(client),
      registry: buildRegistry(),
      breaker: breaker(),
      catalog,
      now: clock(),
      signal: new AbortController().signal,
    });

    const out = await execute(plan(["deepseek/deepseek-v4-flash"]), req({}));

    expect(out.responseMetadata).toEqual({
      "openai-model": "gpt-5.6-sol",
      "x-codex-turn-state": "turn-state-1",
      "x-request-id": "req-upstream-1",
    });
  });

  it("the shipped `json` lane serves its json-capable primary and never reaches the */auto tail", async () => {
    const { client, calls } = stubProvider();
    const execute = createExecute({
      defaultProvider: client,
      providers: providerClients(client),
      registry: buildRegistry(),
      breaker: breaker(),
      catalog,
      now: clock(),
      signal: new AbortController().signal,
    });
    // Expand the REAL shipped `json` lane: primary openai-codex/gpt-6.1-sol, then
    // balanced (whose tail is zenmux/auto + openrouter/auto, both json-incapable).
    const chain = expandChain("json");
    expect(chain).toContain("openai-codex/gpt-6.1-sol");
    expect(chain).toContain("zenmux/auto");
    expect(chain).toContain("openrouter/auto");
    const out = await execute(plan(chain), req({ response_format: { type: "json_object" } }));
    expect(out.final.status).toBe("ok");
    // The json primary openai-codex/gpt-6.1-sol is json-capable AND serves
    // non-stream requests, so it lands FIRST — the json-incapable */auto tails
    // (which WOULD be pruned, proven head-on by the previous test) are never
    // reached. The upstream `model` is the bare provider_model.
    if (out.final.status === "ok") expect(out.final.alias).toBe("openai-codex/gpt-6.1-sol");
    expect(calls).toEqual(["openai-codex/gpt-6.1-sol"]);
  });

  it("a chain of ONLY json-incapable candidates → capability_unsatisfiable (422 class)", async () => {
    const { client, calls } = stubProvider();
    const execute = createExecute({
      defaultProvider: client,
      providers: providerClients(client),
      registry: buildRegistry(),
      breaker: breaker(),
      catalog,
      now: clock(),
      signal: new AbortController().signal,
    });
    // Both candidates are the real json-INCAPABLE auto aliases. A needs_json
    // request can satisfy NEITHER → no candidate is ever attempted → the
    // structured terminal error is capability_unsatisfiable (maps to 422),
    // distinct from all_providers_failed (502) / lane_unavailable (503).
    const chain = ["zenmux/auto", "openrouter/auto"];
    const out = await execute(plan(chain), req({ response_format: { type: "json_object" } }));
    expect(out.final.status).toBe("error");
    if (out.final.status === "error") {
      expect(out.final.error.error_class).toBe("capability_unsatisfiable");
    }
    expect(out.attempts.every((a) => a.skipped)).toBe(true);
    expect(out.attempts.map((a) => a.skip_reason)).toEqual(["no_json_support", "no_json_support"]);
    // Nothing was invoked upstream.
    expect(calls).toEqual([]);
  });

  it("COMPUTES a non-null cost_usd from the aligned pricing catalog on a served attempt", async () => {
    const { client } = stubProvider();
    const execute = createExecute({
      defaultProvider: client,
      providers: providerClients(client),
      registry: buildRegistry(),
      breaker: breaker(),
      catalog,
      now: clock(),
      signal: new AbortController().signal,
    });
    // Serve a plain (non-stream) request on the balanced head
    // deepseek/deepseek-v4-pro (json-capable, non-stream OK).
    const out = await execute(plan(["deepseek/deepseek-v4-pro"]), req());
    expect(out.final.status).toBe("ok");
    const served = out.attempts.find((a) => a.status === "ok");
    expect(served).toBeDefined();
    // 1,000 input at $1.32/M and 500 output at $3.96/M.
    expect(served?.cost_usd).not.toBeNull();
    expect(served?.cost_usd).toBeCloseTo(0.0033, 9);
  });
});
