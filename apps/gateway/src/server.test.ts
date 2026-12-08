import { fileURLToPath } from "node:url";
import type { ExecutionPlan, ProviderClient } from "@helm/core";
import { createCircuitBreaker, loadConfig } from "@helm/core";
import type { InternalRequest } from "@helm/shared";
import { RuntimeSettingsSchema } from "@helm/shared";
import { Hono } from "hono";
import { getGlobalDispatcher, MockAgent, setGlobalDispatcher } from "undici";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createExecute } from "./routes/execute.js";
import {
  buildInternalLlmKeyInput,
  buildProviderClients,
  buildRegistry,
  createUnavailableProviderClient,
  estimateRequestTokens,
  supportsAutomaticVacuum,
  testStaticProviderKey,
} from "./server.js";

// A minimal Hono context whose request carries the given content-length header.
// We never read the body here — the estimator must derive its estimate WITHOUT
// consuming the stream, so the downstream route can still parse the body.
async function ctxWithContentLength(
  len: string | null,
): Promise<Parameters<Parameters<Hono["use"]>[1]>[0]> {
  const app = new Hono();
  let captured: unknown;
  app.use("*", async (c, next) => {
    captured = c;
    await next();
  });
  app.get("/", (c) => c.text("ok"));
  const headers: Record<string, string> = {};
  if (len !== null) headers["content-length"] = len;
  await app.request("/", { headers });
  // biome-ignore lint/suspicious/noExplicitAny: test narrows the captured context
  return captured as any;
}

describe("estimateRequestTokens", () => {
  it("derives a deterministic estimate of ceil(content-length / 4)", async () => {
    const c = await ctxWithContentLength("400");
    expect(estimateRequestTokens(c)).toBe(100);
  });

  it("rounds up partial tokens (ceil, not floor)", async () => {
    const c = await ctxWithContentLength("401");
    expect(estimateRequestTokens(c)).toBe(101);
  });

  it("estimates 0 when no content-length is present (cannot size the body)", async () => {
    const c = await ctxWithContentLength(null);
    expect(estimateRequestTokens(c)).toBe(0);
  });

  it("estimates 0 for a non-numeric / malformed content-length (never NaN)", async () => {
    const c = await ctxWithContentLength("not-a-number");
    expect(estimateRequestTokens(c)).toBe(0);
  });

  it("estimates 0 for a negative content-length (clamped, never negative)", async () => {
    const c = await ctxWithContentLength("-100");
    expect(estimateRequestTokens(c)).toBe(0);
  });
});

describe("native_protocol_passthrough runtime flag", () => {
  it("defaults ON (same-protocol passthrough is the default posture)", () => {
    // The whole-object default — the SAME schema the gateway loads runtime
    // settings through. An empty blob must parse to passthrough ON; cross-protocol
    // and openai_chat traffic still falls back to translation inside the guard.
    const parsed = RuntimeSettingsSchema.parse({});
    expect(parsed.native_protocol_passthrough).toBe(true);
  });
});

describe("tool_call_xml_recovery runtime flag", () => {
  it("defaults ON so malformed upstream tool XML is recovered defensively", () => {
    const parsed = RuntimeSettingsSchema.parse({});
    expect(parsed.tool_call_xml_recovery).toBe(true);
  });
});

describe("automatic VACUUM", () => {
  it("runs only for SQLite stores", () => {
    expect(supportsAutomaticVacuum("sqlite")).toBe(true);
    expect(supportsAutomaticVacuum("supabase")).toBe(false);
  });
});

describe("buildInternalLlmKeyInput", () => {
  it("mints an internal key that cannot self-observe or inherit user rate limits", () => {
    const input = buildInternalLlmKeyInput({
      plaintext: "helm_live_internal",
      hash: "hash",
      prefix: "helm_live_in",
    });

    expect(input.memoryMode).toBe("off");
    expect(input.memoryThreadSource).toBe("header");
    expect(input.rateLimitRpm).toBe(0);
    expect(input.rateLimitTpm).toBe(0);
  });
});

describe("buildProviderClients provider dispatch", () => {
  it.each([
    "gpt-6.1-sol",
    "gpt-6.1-terra",
  ])("sends configured %s tools and reasoning through Responses", async (model) => {
    const config = loadConfig({
      configDir: fileURLToPath(new URL("../../../config", import.meta.url)),
      env: {},
    });
    const provider = config.providers.find((p) => p.name === "openai-responses");
    if (!provider) throw new Error("Missing GPT-6.1 Responses provider");
    const fetchMock = vi.fn(async () =>
      Response.json({ id: "r", object: "response", status: "completed", output: [] }),
    );
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    vi.stubGlobal("fetch", fetchMock);
    try {
      const client = buildProviderClients([provider], "https://fallback.invalid", 1_000).get(
        "openai-responses",
      );
      expect(client?.nativeProtocolProfile).toBe("generic_openai_responses");
      await client?.chatCompletion({
        model,
        messages: [{ role: "user", content: "Check the weather" }],
        reasoning_effort: "high",
        tools: [
          { type: "function", function: { name: "weather", parameters: { type: "object" } } },
        ],
      });
      expect(fetchMock).toHaveBeenCalledOnce();
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(String(url)).toBe("https://api.openai.com/v1/responses");
      expect(JSON.parse(String(init.body))).toMatchObject({
        model,
        reasoning: { effort: "high" },
        tools: [{ type: "function", name: "weather", parameters: { type: "object" } }],
      });
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("creates an Anthropic-native client with provider-backed count_tokens", () => {
    const previous = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "anthropic-secret";
    try {
      const clients = buildProviderClients(
        [
          {
            name: "anthropic",
            alias: "anthropic",
            type: "anthropic",
            base_url: "https://api.anthropic.com",
            api_key_env: "ANTHROPIC_API_KEY",
            models: [{ alias: "claude/sonnet", provider_model: "claude-sonnet" }],
            targetProviderProtocol: "anthropic_messages",
            map_developer_role_to_system: false,
            claude_cli_fingerprint_mode: "auto",
            transport_profile: "default",
            normalize_reasoning_delta_alias: false,
            response_model_policy: "provider",
          },
        ],
        "https://fallback.invalid",
        1_000,
      );

      const client = clients.get("anthropic");
      expect(client?.nativeProtocolProfile).toBe("anthropic_messages");
      expect(typeof client?.countTokens).toBe("function");
    } finally {
      if (previous === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = previous;
    }
  });

  it("creates a DeepSeek Responses client that passes through and drops search call items", async () => {
    const previous = process.env.DEEPSEEK_API_KEY;
    process.env.DEEPSEEK_API_KEY = "deepseek-secret";
    const previousDispatcher = getGlobalDispatcher();
    const dispatcher = new MockAgent();
    dispatcher.disableNetConnect();
    setGlobalDispatcher(dispatcher);
    let seenBody: Record<string, unknown> = {};
    dispatcher
      .get("https://api.deepseek.com")
      .intercept({ path: "/v1/responses", method: "POST" })
      .reply(
        200,
        ({ body }) => {
          seenBody = JSON.parse(String(body));
          return { id: "r", object: "response", status: "completed", output: [] };
        },
        { headers: { "content-type": "application/json" } },
      );
    try {
      const clients = buildProviderClients(
        [
          {
            name: "deepseek-responses",
            alias: "deepseek-responses",
            type: "deepseek-responses",
            base_url: "https://api.deepseek.com/v1",
            api_key_env: "DEEPSEEK_API_KEY",
            models: [{ alias: "deepseek-responses/flash", provider_model: "deepseek-flash" }],
            targetProviderProtocol: "openai_responses",
            map_developer_role_to_system: false,
            claude_cli_fingerprint_mode: "auto",
            transport_profile: "default",
            normalize_reasoning_delta_alias: false,
            response_model_policy: "provider",
          },
        ],
        "https://fallback.invalid",
        1_000,
      );

      const client = clients.get("deepseek-responses");
      // Reuses the generic Responses wire profile on purpose: the executor's
      // Codex-shim guard keys off "not generic", and DeepSeek must NOT get the
      // Codex shims (it accepts temperature / max_output_tokens).
      expect(client?.nativeProtocolProfile).toBe("generic_openai_responses");
      // Opts out of the xAI-style downgrade-to-translate: DeepSeek parses the Codex
      // items and REQUIRES the reasoning ones back, which translation would drop.
      expect(client?.supportsResponsesNativeItems).toBe(true);
      expect(typeof client?.nativePassthrough).toBe("function");
      expect(typeof client?.nativePassthroughStream).toBe("function");

      await client?.nativePassthrough?.({
        model: "deepseek-flash",
        input: [
          { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
          { type: "web_search_call", id: "ws_1", status: "completed" },
        ],
      });

      // The live endpoint 400s on an echoed-back web_search_call.
      expect(seenBody.input).toEqual([
        { type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] },
      ]);
      // DeepSeek is NOT stream-only and honours these; the xAI shims must stay off.
      expect(seenBody.stream).toBeUndefined();
      expect(seenBody.instructions).toBeUndefined();
    } finally {
      setGlobalDispatcher(previousDispatcher);
      await dispatcher.close();
      if (previous === undefined) delete process.env.DEEPSEEK_API_KEY;
      else process.env.DEEPSEEK_API_KEY = previous;
    }
  });

  it("creates a Gemini-native client for provider type gemini", () => {
    const previous = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "gemini-secret";
    try {
      const clients = buildProviderClients(
        [
          {
            name: "google",
            alias: "google",
            type: "gemini",
            base_url: "https://generativelanguage.googleapis.com/v1beta",
            api_key_env: "GEMINI_API_KEY",
            models: [{ alias: "gemini/flash", provider_model: "gemini-2.0-flash" }],
            targetProviderProtocol: "gemini",
            map_developer_role_to_system: false,
            claude_cli_fingerprint_mode: "auto",
            transport_profile: "default",
            normalize_reasoning_delta_alias: false,
            response_model_policy: "provider",
          },
        ],
        "https://fallback.invalid",
        1_000,
      );

      const client = clients.get("google");
      expect(client?.nativeProtocolProfile).toBe("gemini");
      expect(typeof client?.nativePassthrough).toBe("function");
      expect(typeof client?.nativePassthroughStream).toBe("function");
      expect(typeof client?.countTokens).toBe("function");
    } finally {
      if (previous === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = previous;
    }
  });
});

describe("first-run provider availability", () => {
  it("uses an explicit key for a live provider test without writing process.env", async () => {
    const previous = process.env.DEEPSEEK_API_KEY;
    delete process.env.DEEPSEEK_API_KEY;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ id: "ok", choices: [{ message: { content: "OK" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    const provider = {
      name: "deepseek",
      alias: "deepseek",
      type: "openai" as const,
      base_url: "https://api.deepseek.com/v1",
      api_key_env: "DEEPSEEK_API_KEY",
      models: [{ alias: "deepseek/test", provider_model: "deepseek-test" }],
      targetProviderProtocol: "openai_chat" as const,
      map_developer_role_to_system: false,
      claude_cli_fingerprint_mode: "auto" as const,
      transport_profile: "default" as const,
      normalize_reasoning_delta_alias: false,
      response_model_policy: "provider" as const,
    };

    try {
      await testStaticProviderKey(provider, "sk-setup-only");
      expect(process.env.DEEPSEEK_API_KEY).toBeUndefined();
      const [, init] = fetchMock.mock.calls[0] ?? [];
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk-setup-only");
      expect(init?.body).toContain('"max_tokens":1');
    } finally {
      if (previous === undefined) delete process.env.DEEPSEEK_API_KEY;
      else process.env.DEEPSEEK_API_KEY = previous;
    }
  });

  describe("static key probe outcomes", () => {
    afterEach(() => vi.restoreAllMocks());
    const provider = {
      name: "deepseek",
      alias: "deepseek",
      type: "openai" as const,
      base_url: "https://api.deepseek.com/v1",
      api_key_env: "DEEPSEEK_API_KEY",
      models: [
        { alias: "deepseek/image", provider_model: "openai/gpt-image-2" },
        { alias: "deepseek/test", provider_model: "deepseek-test" },
      ],
      targetProviderProtocol: "openai_chat" as const,
      map_developer_role_to_system: false,
      claude_cli_fingerprint_mode: "auto" as const,
      transport_profile: "default" as const,
      normalize_reasoning_delta_alias: false,
      response_model_policy: "provider" as const,
    };
    const upstream = (status: number, message: string) =>
      vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(JSON.stringify({ error: { message, type: "x" } }), {
          status,
          headers: { "content-type": "application/json" },
        }),
      );

    it("accepts a valid key with no balance (402) and returns a warning", async () => {
      upstream(402, "Insufficient Balance");
      const result = await testStaticProviderKey(provider, "sk-valid");
      expect(result.warning).toContain("Insufficient Balance");
    });

    it("accepts a rate-limited key (429) with a warning", async () => {
      upstream(429, "Rate limit reached");
      const result = await testStaticProviderKey(provider, "sk-valid");
      expect(result.warning).toContain("Rate limit reached");
    });

    it("rejects an invalid key (401) with the upstream reason instead of a bare status", async () => {
      upstream(401, "Authentication Fails, Your api key: ****abcd is invalid");
      await expect(testStaticProviderKey(provider, "sk-bad")).rejects.toThrow(
        /401.*Authentication Fails/,
      );
    });

    it("trims pasted whitespace and skips media-only models when probing", async () => {
      const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(JSON.stringify({ id: "ok", choices: [{ message: { content: "OK" } }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      const result = await testStaticProviderKey(provider, "  sk-padded\n");
      expect(result.warning).toBeUndefined();
      const [, init] = fetchMock.mock.calls[0] ?? [];
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk-padded");
      expect(init?.body).toContain('"model":"deepseek-test"');
    });
  });

  it("provides a deterministic fail-open client when no static provider is configured", async () => {
    const client = createUnavailableProviderClient("deepseek");
    await expect(client.chatCompletion({ model: "m" })).rejects.toThrow(
      "provider deepseek is not configured",
    );
    await expect(async () => {
      for await (const _chunk of client.chatCompletionStream({ model: "m" })) {
        // no chunks are expected
      }
    }).rejects.toThrow("provider deepseek is not configured");
  });
});

// A gateway-shaped InternalRequest. `protocol` defaults to anthropic_messages
// here because these tests exercise the SAME-protocol passthrough decision (an
// openai_chat source would short-circuit at `source_protocol_is_lingua_franca`
// before the backfilled target protocol is ever consulted).
function gatewayReq(over: Partial<InternalRequest> = {}): InternalRequest {
  return {
    request_id: "req-1",
    protocol: "anthropic_messages",
    account_id: "acct",
    api_key_id: "k1",
    user_id: null,
    org_id: null,
    requested_model: "balanced",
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

// A verbatim native Anthropic body carried on the request (the messages route
// stamps this onto ir.metadata.native_request → toInternalRequest copies it).
function nativeAnthropicRequest(): Record<string, unknown> {
  return { model: "claude-x", messages: [{ role: "user", content: "hello" }], max_tokens: 16 };
}

function gatewayPlan(alias: string): ExecutionPlan {
  return { selected_lane: "balanced", candidate_chain: [alias], explicit_model: null };
}

// A provider with NO nativePassthrough method (the common case — only the
// Anthropic native client implements it). The guard must reach
// `provider_lacks_passthrough`, NOT a fake protocol mismatch.
function okProvider(): ProviderClient {
  return {
    chatCompletion: vi.fn().mockResolvedValue({ id: "ok" }),
    chatCompletionStream: vi.fn(),
  } as unknown as ProviderClient;
}

// A provider that DOES implement nativePassthrough — used to prove the
// compatibility-rewrite flag (not the missing method) is what disables passthrough.
function passthroughProvider(): ProviderClient {
  return {
    chatCompletion: vi.fn().mockResolvedValue({ id: "translated" }),
    chatCompletionStream: vi.fn(),
    nativePassthrough: vi.fn().mockResolvedValue({ id: "native" }),
  } as unknown as ProviderClient;
}

describe("buildRegistry backfill metadata through execute", () => {
  it("preserves a non-OpenAI primary protocol for a bare lane alias (not mislabeled openai_chat)", async () => {
    const provider = okProvider();
    const registry = buildRegistry(
      [
        {
          name: "anthropic",
          alias: "anthropic",
          type: "anthropic",
          base_url: "https://api.anthropic.com",
          api_key_env: "ANTHROPIC_API_KEY",
          models: [],
          targetProviderProtocol: "anthropic_messages",
          map_developer_role_to_system: false,
          claude_cli_fingerprint_mode: "auto",
          transport_profile: "default",
          normalize_reasoning_delta_alias: false,
          response_model_policy: "provider",
        },
      ],
      "anthropic",
      "https://api.anthropic.com",
      "ANTHROPIC_API_KEY",
      {
        balanced: {
          primary: "claude-bare",
          fallback: [],
          constraints: { require_tools: false, require_json: false, require_vision: false },
        },
      },
      "https://fallback.invalid",
    );
    const execute = createExecute({
      defaultProvider: provider,
      providers: new Map([["anthropic", provider]]),
      registry,
      breaker: createCircuitBreaker({
        config: { failureThreshold: 5, cooldownMs: 1000 },
        now: () => 0,
      }),
      catalog: new Map(),
      now: () => 0,
      signal: new AbortController().signal,
      nativeProtocolPassthroughEnabled: () => true,
    });

    const out = await execute(
      gatewayPlan("claude-bare"),
      gatewayReq({ native_request: nativeAnthropicRequest() }),
    );

    expect(out.final.status).toBe("ok");
    // The backfilled bare alias carried the PRIMARY's anthropic_messages protocol
    // (not the default openai_chat). The source protocol matched the target, so the
    // guard advanced past protocol_mismatch and disabled on the only remaining
    // gate (the default provider has no nativePassthrough method).
    expect(out.attempts[0]).toMatchObject({
      provider_name: "anthropic",
      provider_model: "claude-bare",
      target_provider_protocol: "anthropic_messages",
      passthrough_used: false,
      passthrough_disable_reason: "provider_lacks_passthrough",
    });
  });

  it("preserves compatibility-rewrite metadata for a bare lane alias", async () => {
    const provider = passthroughProvider();
    const registry = buildRegistry(
      [
        {
          name: "anthropic",
          alias: "anthropic",
          type: "anthropic",
          base_url: "https://api.anthropic.com",
          api_key_env: "ANTHROPIC_API_KEY",
          models: [],
          targetProviderProtocol: "anthropic_messages",
          // The compatibility shim disables verbatim passthrough — even though the
          // provider implements nativePassthrough and the protocols match.
          map_developer_role_to_system: true,
          claude_cli_fingerprint_mode: "auto",
          transport_profile: "default",
          normalize_reasoning_delta_alias: false,
          response_model_policy: "provider",
        },
      ],
      "anthropic",
      "https://api.anthropic.com",
      "ANTHROPIC_API_KEY",
      {
        balanced: {
          primary: "claude-bare",
          fallback: [],
          constraints: { require_tools: false, require_json: false, require_vision: false },
        },
      },
      "https://fallback.invalid",
    );
    const execute = createExecute({
      defaultProvider: provider,
      providers: new Map([["anthropic", provider]]),
      registry,
      breaker: createCircuitBreaker({
        config: { failureThreshold: 5, cooldownMs: 1000 },
        now: () => 0,
      }),
      catalog: new Map(),
      now: () => 0,
      signal: new AbortController().signal,
      nativeProtocolPassthroughEnabled: () => true,
    });

    const out = await execute(
      gatewayPlan("claude-bare"),
      gatewayReq({ native_request: nativeAnthropicRequest() }),
    );

    expect(out.final.status).toBe("ok");
    expect(out.attempts[0]).toMatchObject({
      provider_name: "anthropic",
      provider_model: "claude-bare",
      target_provider_protocol: "anthropic_messages",
      passthrough_used: false,
      passthrough_disable_reason: "provider_requires_compatibility_rewrite",
    });
  });
});
