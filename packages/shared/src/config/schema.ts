import { z } from "zod";
import { TargetProviderProtocolSchema } from "../request/schema.js";
import { ApiKeyPoolConfigSchema } from "./api-key-pool.js";
import { ClassifierConfigSchema } from "./classifier-schema.js";
import { LanesConfigSchema } from "./lanes-schema.js";
import { MemoryConfigSchema } from "./memory-schema.js";
import { PoliciesConfigSchema } from "./policy-schema.js";

// Config-as-code: behavior is driven by config/*.yaml + env, not code changes.
// These schemas validate server / auth / providers / runtime / classifier /
// lanes / policies. Per CLAUDE.md principle 2, invalid config is fail-closed
// (the loader parse()s and refuses to start on failure). Single source of truth
// via z.infer. See docs/02, 04, 06.
//
// lanes/policies validate against the SAME LanesConfigSchema/PoliciesConfigSchema
// the router consumes (re-exported by @helm/core) — schema-first, no duplicate
// shapes.

export function isInternalProvider(p: { type: string; base_url?: string }): boolean {
  if (!["whisperx-asr", "openai"].includes(p.type) || !p.base_url) return false;
  try {
    const url = new URL(p.base_url);
    const octets = url.hostname.split(".").map(Number);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      octets.length === 4 &&
      octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) &&
      (octets[0] === 10 ||
        (octets[0] === 172 && (octets[1] ?? -1) >= 16 && (octets[1] ?? -1) <= 31) ||
        (octets[0] === 192 && octets[1] === 168))
    );
  } catch {
    return false;
  }
}

export const ServerConfigSchema = z.object({
  host: z.string().default("0.0.0.0"),
  port: z.number().int().min(1).max(65535).default(8080),
  base_path: z.string().default("/"),
});

export const BootstrapConfigSchema = z.object({
  generate_if_missing: z.boolean().default(true),
  persist_to: z.string().min(1), // file path / env / DB reference
  print_once: z.boolean().default(true),
});

export const AuthConfigSchema = z.object({
  // API-key auth is MANDATORY (spec / principle: 强制 API key 鉴权). Modeled as a
  // literal `true` so a config that tries to disable it FAILS CLOSED at load (review
  // H2) — previously this was a plain boolean that was never consulted, so
  // `require_api_key: false` was silently ignored (a knob that lied). Auth is enforced
  // unconditionally regardless; the field stays for forward-compat + explicit intent.
  require_api_key: z.literal(true).default(true),
  bootstrap: BootstrapConfigSchema,
});

// One alias -> provider_model mapping inside a provider. The internal `alias`
// is what lanes/policies reference (principle 6); `provider_model` is the
// provider's real model id (internal supply-chain detail). Both required so a
// half-specified mapping fails closed (principle 2).
export const ProviderModelSchema = z.object({
  alias: z.string().min(1),
  provider_model: z.string().min(1),
});

export function inferTargetProviderProtocol(
  type: string,
): z.infer<typeof TargetProviderProtocolSchema> {
  if (type === "openai-responses") return "openai_responses";
  if (type === "openai-responses-generic" || type === "openai_responses_generic")
    return "openai_responses";
  // DeepSeek's own Responses endpoint: OpenAI-shaped, but it needs its own client
  // profile (it REQUIRES reasoning echo-back and rejects built-in search items).
  if (type === "deepseek-responses") return "openai_responses";
  if (type === "anthropic") return "anthropic_messages";
  if (type === "gemini") return "gemini";
  return "openai_chat";
}

// OAuth credential reference for subscription / SSO upstreams (issue #38). Like
// api_key_env, this carries env-var NAMES only — never a plaintext token, secret,
// or client id (principle 7). Helm refreshes the access token non-interactively
// (refresh_token / client_credentials grants); the interactive authorization_code
// flow is out of scope (no redirect/callback route — see implementation-notes D1).
//   - grant: which non-interactive grant to use (default refresh_token).
//   - token_url: the OAuth token endpoint (URL, validated).
//   - client_id_env / client_secret_env: env var NAMES holding the OAuth client
//     credentials (both required — the token request is client-authenticated).
//   - refresh_token_env: env var NAME holding the refresh token. REQUIRED for the
//     refresh_token grant (enforced below); unused by client_credentials.
//   - scopes / audience: optional OAuth parameters forwarded in the token request.
export const OAuthConfigSchema = z
  .object({
    grant: z.enum(["refresh_token", "client_credentials"]).default("refresh_token"),
    token_url: z.url().refine(
      (url) => {
        try {
          const parsed = new URL(url);
          if (parsed.protocol === "https:") return true;
          if (parsed.protocol !== "http:") return false;
          return ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
        } catch {
          return false;
        }
      },
      { message: "oauth token_url must use https except localhost/127.0.0.1/[::1]" },
    ),
    client_id_env: z.string().min(1), // env var NAME, not a plaintext client id
    client_secret_env: z.string().min(1), // env var NAME, not a plaintext secret
    refresh_token_env: z.string().min(1).optional(), // env var NAME; required for refresh_token
    scopes: z.array(z.string()).default([]),
    audience: z.string().min(1).optional(),
  })
  .refine((o) => o.grant !== "refresh_token" || o.refresh_token_env !== undefined, {
    message: "oauth grant `refresh_token` requires `refresh_token_env`",
    path: ["refresh_token_env"],
  });

// PRESET subscription OAuth (issue #38): a built-in interactive provider whose
// client id / endpoints / scopes are baked in and whose credentials live in the
// OAuthTokenStore (populated by `helm oauth login <provider>`), NOT in env. So,
// unlike the confidential block above, this carries NO env names and NO secret —
// just which provider preset to use. `.strict()` keeps it disjoint from the
// confidential block in the union below (a confidential object's token_url/
// *_env keys are rejected here, so it can only match the confidential branch).
//   - provider: which built-in subscription flow — anthropic (Claude Pro/Max),
//     github-copilot, openai-codex (ChatGPT Plus/Pro), or xai (SuperGrok/X Premium).
//   - account: logical account label for multi-account installs (default 'default').
export const OAuthPresetConfigSchema = z
  .object({
    provider: z.enum(["anthropic", "github-copilot", "openai-codex", "xai"]),
    account: z.string().min(1).default("default"),
  })
  .strict();

// A provider's `oauth` block is EITHER the confidential-client config (generic
// SSO / client_credentials) OR a subscription preset. The union tries confidential
// first; a preset object (no token_url / *_env) falls through to the preset branch.
export const OAuthCredentialSchema = z.union([OAuthConfigSchema, OAuthPresetConfigSchema]);

const RemoteMediaFetchConfigSchema = z.object({
  enabled: z.boolean().default(false),
  max_bytes: z.number().int().positive().default(5_000_000),
  timeout_ms: z.number().int().positive().default(5_000),
  max_redirects: z.number().int().nonnegative().default(2),
  allowed_mime_types: z.array(z.string().min(1)).optional(),
});

// Discriminate the two oauth modes at the use site (server wiring): a preset block
// is the one carrying a `provider` field.
export function isOAuthPreset(
  o: z.infer<typeof OAuthCredentialSchema>,
): o is z.infer<typeof OAuthPresetConfigSchema> {
  return "provider" in o;
}

// Unified provider config — the SINGLE shape both config-loader and the provider
// registry agree on (reconciles the two divergent ProviderConfig shapes noted in
// implementation-notes provider.registry). A provider carries:
//   - a stable id: `name` (preferred) OR the legacy `alias` (Phase-0 passthrough
//     used `alias`); when only `alias` is given, `name` is derived from it so the
//     registry always has a provider id.
//   - `type` (openai | anthropic | ...): optional, defaults to "openai".
//   - `base_url?`, and EXACTLY ONE credential reference:
//       * `api_key_env` (static key — env var NAME, never a plaintext key), OR
//       * `oauth` (OAuth subscription/SSO credential — env var NAMES only).
//     The exactly-one rule is fail-closed below (principle 2): a half-specified
//     credential (both / neither) refuses to start.
//   - `models[]`: per-model alias mapping. OPTIONAL (defaults to []) so the
//     Phase-0 OpenAI-compatible passthrough provider (no models[]) keeps working.
//   - `map_developer_role_to_system`: opt-in compatibility shim for OpenAI-
//     compatible upstreams that reject OpenAI's newer `developer` role (e.g.
//     official DeepSeek). Kept provider-scoped so true OpenAI/Codex can preserve
//     the higher-priority role.
//   - `normalize_reasoning_delta_alias`: opt-in stream shim for OpenAI-compatible
//     upstreams that send choices[].delta.reasoning instead of reasoning_content.
// Credentials are stored as a REFERENCE (env var name) only — never plaintext.
export const ProviderConfigSchema = z
  .object({
    // At least one of name/alias identifies the provider. `alias` is the legacy
    // Phase-0 field; `name` is the registry-facing id. Kept optional individually
    // and reconciled by the transform below (refine guards "neither given").
    name: z.string().min(1).optional(),
    alias: z.string().min(1).optional(),
    type: z.string().min(1).default("openai"), // openai | anthropic | openai-responses | ... (not locked in MVP)
    base_url: z.url().optional(),
    // Credential reference: env var name, not plaintext. OPTIONAL now that an
    // `oauth` block is an alternative; the exactly-one refine below keeps a
    // provider from booting with both / neither.
    api_key_env: z.string().min(1).optional(),
    api_key_pool: ApiKeyPoolConfigSchema.optional(),
    media_account_id: z.string().trim().min(1).max(128).optional(),
    // CLI owns its credentials. Bind a dedicated personal profile to one canvas.
    dreamina: z
      .strictObject({
        profile: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
        project_id: z.uuid(),
        max_credits: z.int().nonnegative(),
      })
      .optional(),
    oauth: OAuthCredentialSchema.optional(),
    models: z.array(ProviderModelSchema).default([]),
    // Provider wire protocol for #217 same-protocol serialization decisions.
    // OpenAI-compatible chat providers default to openai_chat; Codex/native
    // Responses and other provider wires must be distinguishable metadata.
    target_provider_protocol: TargetProviderProtocolSchema.optional(),
    map_developer_role_to_system: z.boolean().default(false),
    claude_cli_fingerprint_mode: z.enum(["auto", "off", "conservative", "strict"]).default("auto"),
    transport_profile: z.enum(["auto", "default", "tls_chrome"]).default("auto"),
    normalize_reasoning_delta_alias: z.boolean().default(false),
    response_model_policy: z.enum(["provider", "requested_alias", "both"]).default("provider"),
    remote_media_fetch: RemoteMediaFetchConfigSchema.optional(),
    whisperx_max_audio_seconds: z.number().int().positive().optional(),
    whisperx_max_concurrent: z.number().int().positive().optional(),
  })
  .superRefine((p, ctx) => {
    if (p.type === "dreamina") {
      if (
        !p.dreamina ||
        !p.media_account_id?.match(/^[1-9][0-9]*$/) ||
        p.api_key_env ||
        p.api_key_pool ||
        p.oauth ||
        p.base_url ||
        p.remote_media_fetch ||
        !p.models.length ||
        p.models.some((m) => !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(m.provider_model))
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["dreamina"],
          message:
            "Dreamina requires a CLI profile, numeric media_account_id, project, credit limit and model IDs without HTTP credentials",
        });
      }
    } else if (p.dreamina) {
      ctx.addIssue({
        code: "custom",
        path: ["dreamina"],
        message: "CLI settings require type dreamina",
      });
    }
    if (p.whisperx_max_audio_seconds !== undefined && p.type !== "whisperx-asr") {
      ctx.addIssue({
        code: "custom",
        path: ["whisperx_max_audio_seconds"],
        message: "audio duration limit applies only to WhisperX",
      });
    }
    if (p.whisperx_max_concurrent !== undefined && p.type !== "whisperx-asr") {
      ctx.addIssue({
        code: "custom",
        path: ["whisperx_max_concurrent"],
        message: "provider concurrency limit applies only to WhisperX",
      });
    }
    if (["openai-audio", "deepgram", "doubao-speech", "whisperx-asr"].includes(p.type)) {
      try {
        const url = new URL(p.base_url ?? "");
        if (
          (p.type === "doubao-speech" &&
            (!p.media_account_id || url.pathname.replace(/\/+$/, "") !== "")) ||
          (p.type === "openai-audio" &&
            p.api_key_pool &&
            p.api_key_pool.credential_type !== "compatible" &&
            (url.origin !== "https://api.openai.com" || !/^\/v1\/?$/.test(url.pathname))) ||
          url.protocol !== "https:" ||
          url.username ||
          url.password ||
          url.search ||
          url.hash ||
          (!p.api_key_env && !p.api_key_pool && !isInternalProvider(p)) ||
          p.oauth
        )
          throw new Error("invalid audio provider");
      } catch {
        ctx.addIssue({
          code: "custom",
          path: ["base_url"],
          message: "audio providers require an explicit HTTPS endpoint and supported credentials",
        });
      }
      return;
    }
    if (!p.type.startsWith("bailian-media") && !p.type.startsWith("minimax-media")) return;
    if (p.type !== "bailian-media" && p.type !== "minimax-media") {
      ctx.addIssue({
        code: "custom",
        path: ["type"],
        message: "unknown native media provider type",
      });
      return;
    }
    if (!p.media_account_id || (!p.api_key_env && !p.api_key_pool) || p.oauth) {
      ctx.addIssue({
        code: "custom",
        path: ["media_account_id"],
        message: "native media requires an explicit account ID and static credential reference",
      });
    }
    try {
      const url = new URL(p.base_url ?? "");
      const expected = p.type === "bailian-media" ? "/api/v1" : "";
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.pathname.replace(/\/+$/, "") !== expected
      )
        throw new Error("invalid endpoint");
    } catch {
      ctx.addIssue({
        code: "custom",
        path: ["base_url"],
        message:
          "native media requires its HTTPS API base endpoint without credentials, query or fragment",
      });
    }
  })
  .refine((p) => p.name !== undefined || p.alias !== undefined, {
    message: "provider requires `name` or `alias`",
    path: ["name"],
  })
  // Exactly one credential mechanism. Applied BEFORE the transform so it reads the
  // raw `api_key_env`/`oauth` fields (the transform only re-keys name/alias and
  // does not touch credentials, but ordering the refine first keeps the guard on
  // the original shape). A provider with both OR neither fails closed (principle 2).
  .refine(
    (p) =>
      (p.api_key_env !== undefined || p.api_key_pool !== undefined) !== (p.oauth !== undefined) ||
      ((p.type === "dreamina" || isInternalProvider(p)) &&
        !p.api_key_env &&
        !p.api_key_pool &&
        !p.oauth),
    {
      message: "provider requires exactly one of `api_key_env` or `oauth`",
      path: ["api_key_env"],
    },
  )
  .refine(
    (p) =>
      !p.api_key_pool ||
      [
        "openai",
        "openai-responses-generic",
        "openai-audio",
        "anthropic",
        "gemini",
        "deepseek-responses",
        "helm",
        "ark",
        "bailian-media",
        "minimax-media",
        "doubao-speech",
        "deepgram",
        "whisperx-asr",
      ].includes(p.type),
    {
      message: "API key pools require an OpenAI Chat, Responses, audio or Anthropic provider",
    },
  )
  .refine(
    (p) =>
      !p.api_key_pool ||
      ![p.name ?? p.alias, p.api_key_pool.id].some((id) =>
        ["anthropic", "openai-codex", "github-copilot", "xai"].includes(id ?? ""),
      ),
    { message: "API key pools must use names distinct from subscription providers" },
  )
  .transform((p) => ({
    // Single source of truth for the provider id: prefer `name`, fall back to the
    // legacy `alias`. Both are kept so existing consumers (auth/server) that read
    // `alias` still work, while the registry reads `name`.
    ...p,
    name: p.name ?? (p.alias as string),
    alias: p.alias ?? (p.name as string),
    targetProviderProtocol: p.target_provider_protocol ?? inferTargetProviderProtocol(p.type),
  }));

// A single quota dimension pair. 0 = that dimension is unlimited (skip the check).
export const RateLimitQuotaSchema = z.object({
  rpm: z.number().int().nonnegative().default(0), // 0 = unlimited
  tpm: z.number().int().nonnegative().default(0),
});

// Per-key partial override: a key may override rpm and/or tpm; absent dimensions
// fall back to `default`. Invalid (negative / non-int) values are fail-closed at
// load time (principle 2) — the limiter never runs on a malformed quota.
export const RateLimitQuotaOverrideSchema = z
  .object({
    rpm: z.number().int().nonnegative().optional(),
    tpm: z.number().int().nonnegative().optional(),
  })
  .strict(); // an override pointing at a non-existent dimension is rejected

export const RateLimitConfigSchema = z.object({
  enabled: z.boolean().default(false), // off by default, zero friction
  default: RateLimitQuotaSchema,
  // key_id -> partial quota override. Missing dimensions fall back to default.
  overrides: z.record(z.string(), RateLimitQuotaOverrideSchema).default({}),
});

// DB abstraction layer (CLAUDE.md "DB abstraction layer"). The gateway switches its Store
// adapter set by config: `sqlite` (default, local file) or `supabase` (hosted
// Postgres). The connection string is referenced by ENV VAR NAME (`url_env`) —
// NEVER a plaintext DSN in config/yaml (mirrors providers[].api_key_env,
// principle 7: no credentials in the repo). An unknown driver is fail-closed
// (the enum rejects it) so a typo can never silently fall back to a wrong store.
export const StoreConfigSchema = z.object({
  driver: z.enum(["sqlite", "supabase"]).default("sqlite"),
  // env var name holding the Postgres connection string (supabase driver). A
  // reference only — the loader/factory resolves it at startup, never logged.
  url_env: z.string().min(1).optional(),
  session_capture_max_mib: z.number().int().min(1).max(65536).optional(),
});

// Opt-in routing feedback from aggregated Agentic Signals. Disabled by default
// so first-boot routing remains deterministic; when enabled, the core may promote
// a degraded ranked lane to a healthier stronger ranked lane inside policy/key
// caps. Thresholds are validated fail-closed here and consumed fail-open at
// runtime, so a signal-store problem never 5xxs a request.
export const RoutingSignalFeedbackConfigSchema = z
  .object({
    enabled: z.boolean().default(false),
    min_samples: z.number().int().positive().default(20),
    max_error_rate: z.number().min(0).max(1).default(0.25),
    max_fallback_rate: z.number().min(0).max(1).default(0.5),
    min_success_rate_delta: z.number().min(0).max(1).default(0.15),
  })
  .strict();

export const RuntimeConfigSchema = z.object({
  outbound_privacy: z.enum(["off", "mask", "block"]).default("off"),
  request_timeout_ms: z.number().int().positive().default(60_000),
  image_request_timeout_ms: z.number().int().positive().max(2_147_483_647).optional(),
  // SSE keep-alive heartbeat (ms). While a STREAMING response idles between upstream
  // chunks, emit an SSE comment (`:\n\n` — ignored by every compliant SSE parser) at
  // this cadence so a front proxy / client idle-timeout does not sever a long but
  // healthy stream (slow generation, tool pauses). 0 disables. Covers ONLY the
  // inter-chunk gap: the first chunk is peeked before the response commits, so
  // pre-first-chunk fallback is unaffected. Overridable via HELM_SSE_HEARTBEAT_MS.
  sse_heartbeat_ms: z.number().int().nonnegative().default(15_000),
  rate_limit: RateLimitConfigSchema,
  // Store driver selection. Defaulted so an absent runtime.store stays on sqlite
  // (back-compat); overridable via HELM_STORE_DRIVER (see env-map).
  store: StoreConfigSchema.prefault({ driver: "sqlite" }),
  signal_feedback: RoutingSignalFeedbackConfigSchema.prefault({}),
});

// Virtual model-alias map (docs/04) — config/model-aliases.yaml, a FLAT map of an
// inbound VENDOR model id (an exact key OR a single-`*` glob) -> a lane name or the
// "auto" sentinel. A compatibility shim: a fixed-model client (Claude CLI, an SDK
// pinned to a vendor id like "claude-opus-4-8") has its `model` field rewritten
// onto a lane BEFORE routing, so it no longer 400s on an unknown model. Only the
// SHAPE is validated here (non-empty string keys/values); the SEMANTIC check —
// every target is a configured lane or "auto" — runs fail-closed at boot
// (validateModelAliasTargets in @helm/core), where the effective lane set (incl.
// DEFAULT_LANES) is known. Optional at the config level: absent => no rewrite
// (behaviour identical to today). Resolver: @helm/core model-alias.resolveModelAlias.
export const ModelAliasesSchema = z.record(z.string().min(1), z.string().min(1));

// Alternate wires share the provider's origin, model ID, credentials and access policy.
// An exact base URL pins the declaration to the intended deployment across admin edits.
const NativeEndpointsSchema = z
  .array(
    z.strictObject({
      provider: z.string().trim().min(1),
      base_url: z.url().refine((v) => {
        const u = new URL(v);
        return (
          ["https:", "http:"].includes(u.protocol) &&
          !u.username &&
          !u.password &&
          !u.search &&
          !u.hash
        );
      }),
      type: z.enum([
        "openai",
        "anthropic",
        "openai-responses-generic",
        "deepseek-responses",
        "gemini",
      ]),
      // Empty path denotes the origin itself (Anthropic appends /v1/messages).
      path: z.string().regex(/^(?:\/[a-zA-Z0-9_-][a-zA-Z0-9._~-]*)*$/),
      models: z.array(z.string().trim().min(1)).min(1),
      map_developer_role_to_system: z.literal(true).optional(),
      supports_tools: z.literal(false).optional(),
      supports_json_schema: z.literal(false).optional(),
    }),
  )
  .superRefine((entries, ctx) => {
    const seen = new Set<string>();
    entries.forEach((entry, i) => {
      for (const model of entry.models) {
        const key = JSON.stringify([
          entry.provider,
          entry.base_url,
          inferTargetProviderProtocol(entry.type),
          model,
        ]);
        if (seen.has(key))
          ctx.addIssue({
            code: "custom",
            message: "duplicate native endpoint for provider, model and protocol",
            path: [i, "models"],
          });
        seen.add(key);
      }
    });
  });

export const HelmConfigSchema = z.object({
  server: ServerConfigSchema,
  auth: AuthConfigSchema,
  providers: z.array(ProviderConfigSchema).min(1),
  native_endpoints: NativeEndpointsSchema.optional(),
  runtime: RuntimeConfigSchema,
  // classifier config (config/classifier.yaml). Defaulted so the existing
  // server/auth/providers/runtime yaml load is not broken if classifier.yaml is
  // absent; schema lives in its own module (classifier-schema.ts).
  classifier: ClassifierConfigSchema.prefault({
    rules: {
      tier_boundaries: {},
      dimensions: {},
      task_keywords: {},
      tool_prefixes: {},
      overrides: {},
      momentum: {},
    },
    // eval omitted: let ClassifierConfigSchema's own eval prefault supply the
    // default model (the hardened eval schema requires `model`).
  }),
  // Lanes (config/lanes.yaml). OPTIONAL at the config level: when lanes.yaml is
  // absent the gateway falls back to core's DEFAULT_LANES (principle 6, the lane
  // abstraction is always present). When PRESENT, it must be a valid LanesConfig
  // (with at least one lane) or the loader fails closed (principle 2). Not
  // defaulted here so the server can distinguish "config provided none" (use
  // DEFAULT_LANES) from "config provided lanes".
  lanes: LanesConfigSchema.optional(),
  // Policies (config/policies.yaml). Defaulted to an empty list so an absent
  // policies.yaml is a no-op (the router runs on lanes alone). A present-but-
  // invalid file still fails closed.
  policies: PoliciesConfigSchema.prefault({ policies: [] }),
  // Memory subtree (config/memory.yaml). NEW per docs/12 — docs/08 left it
  // deferred. Prefaulted so an absent memory.yaml stays on all-defaults
  // (forgetting.enabled:false → behaviour identical to today); a present-but-
  // invalid file still fails closed (principle 2). Empty prefault lets
  // MemoryConfigSchema's own field defaults supply the nested tree.
  memory: MemoryConfigSchema.prefault({}),
  // Virtual model aliases (config/model-aliases.yaml). OPTIONAL: absent →
  // config.model_aliases undefined → no rewrite (today's behaviour). A present-
  // but-malformed file (non-string key/value) fails closed here; the lane-target
  // semantic check is fail-closed at boot (validateModelAliasTargets).
  model_aliases: ModelAliasesSchema.optional(),
});

export type ServerConfig = z.infer<typeof ServerConfigSchema>;
export type BootstrapConfig = z.infer<typeof BootstrapConfigSchema>;
export type AuthConfig = z.infer<typeof AuthConfigSchema>;
export type ProviderModel = z.infer<typeof ProviderModelSchema>;
export type OAuthConfig = z.infer<typeof OAuthConfigSchema>;
export type OAuthPresetConfig = z.infer<typeof OAuthPresetConfigSchema>;
export type OAuthCredential = z.infer<typeof OAuthCredentialSchema>;
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;
export type RateLimitQuota = z.infer<typeof RateLimitQuotaSchema>;
export type RateLimitQuotaOverride = z.infer<typeof RateLimitQuotaOverrideSchema>;
export type RateLimitConfig = z.infer<typeof RateLimitConfigSchema>;
export type StoreConfig = z.infer<typeof StoreConfigSchema>;
export type RoutingSignalFeedbackConfig = z.infer<typeof RoutingSignalFeedbackConfigSchema>;
export type RuntimeConfig = z.infer<typeof RuntimeConfigSchema>;
export type ModelAliases = z.infer<typeof ModelAliasesSchema>;
export type HelmConfig = z.infer<typeof HelmConfigSchema>;

// Re-export the memory subtree's public surface from the config barrel so
// consumers import the whole config model from one place (schema-first).
export {
  type CompactionOverrides,
  CompactionOverridesSchema,
  type ForgettingConfig,
  ForgettingSchema,
  type MemoryConfig,
  MemoryConfigSchema,
  type MemoryLlmConfig,
  MemoryLlmSchema,
} from "./memory-schema.js";
