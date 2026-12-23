import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CapabilitiesOverrideSchema, HelmConfigSchema } from "@helm/shared";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { loadRuntimeCatalog } from "../catalog/load.js";
import { expandLaneChain } from "../lanes/expand-chain.js";
import { CodexModelsResponseSchema } from "../provider/oauth/codex-model-info.js";
import { resolveModelAlias, validateModelAliasTargets } from "../routing/model-alias.js";
import { loadConfig } from "./loader.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "../../../..");
const configDir = join(repoRoot, "config");

function readYaml(file: string): unknown {
  return parseYaml(readFileSync(join(configDir, file), "utf8"));
}

describe("checked-in config samples", () => {
  it("registers Fun-ASR and Paraformer lanes with native audio-second prices", () => {
    const cfg = loadConfig({ configDir, env: {} });
    expect(cfg.providers.find((p) => p.name === "bailian")).toMatchObject({
      type: "bailian-media",
      api_key_env: "BAILIAN_API_KEY",
      base_url: "https://dashscope.aliyuncs.com/api/v1",
    });
    const catalog = loadRuntimeCatalog({ configDir });
    for (const [lane, model, price] of [
      ["transcription-fun-asr", "fun-asr", 0.00022],
      ["transcription-paraformer", "paraformer-v2", 0.00008],
    ] as const) {
      const alias = `bailian/${model}`;
      expect(expandLaneChain(lane, cfg.lanes ?? {})).toEqual([alias]);
      expect(expandLaneChain("balanced", cfg.lanes ?? {})).not.toContain(alias);
      expect(catalog.get(alias)?.capabilities).toMatchObject({
        modalities: ["audio"],
        supportsStreaming: false,
      });
      expect(catalog.get(alias)?.pricing.media).toMatchObject({
        currency: "CNY",
        region: "cn-beijing",
        providerModel: model,
        verifiedOn: model === "fun-asr" ? "2026-11-20" : "2026-11-16",
        rates: [{ direction: "input_audio", unit: "second", price }],
      });
    }
  });

  it("registers Doubao speech separately from Ark with dedicated lanes and native CNY prices", () => {
    const cfg = loadConfig({ configDir, env: {} });
    const doubao = cfg.providers.find((p) => p.name === "doubao");
    expect(doubao).toMatchObject({
      type: "doubao-speech",
      base_url: "https://openspeech.bytedance.com",
      api_key_env: "DOUBAO_SPEECH_API_KEY",
      media_account_id: "doubao-speech-default",
    });
    expect(doubao?.models.map((m) => m.alias)).toEqual(["doubao/seed-tts-2.0", "doubao/bigmodel"]);
    const catalog = loadRuntimeCatalog({ configDir });
    for (const [lane, alias] of [["doubao-transcription-file", "doubao/bigmodel"]] as const) {
      expect(expandLaneChain(lane, cfg.lanes ?? {})).toEqual([alias]);
      expect(expandLaneChain("balanced", cfg.lanes ?? {})).not.toContain(alias);
    }
    expect(expandLaneChain("doubao-speech", cfg.lanes ?? {})).toEqual([
      "doubao-voice/seed-tts-3.0",
      "doubao/seed-tts-2.0",
    ]);
    expect(catalog.get("doubao-voice/seed-tts-3.0")?.pricing.media?.rates[0]?.price).toBe(1.5);
    expect(catalog.get("doubao/seed-tts-2.0")?.capabilities.outputAudio).toBe(true);
    expect(catalog.get("doubao/bigmodel")?.capabilities.modalities).toEqual(["audio"]);
    expect(catalog.get("doubao/bigmodel")?.capabilities.supportsStreaming).toBe(false);
    expect(catalog.get("doubao/seed-tts-2.0")?.pricing.media).toMatchObject({
      currency: "CNY",
      providerModel: "seed-tts-2.0",
      rates: [{ direction: "input", unit: "ten_thousand_billable_characters", price: 3 }],
    });
    expect(catalog.get("doubao/bigmodel")?.pricing.media).toMatchObject({
      currency: "CNY",
      providerModel: "bigmodel",
      rates: [{ direction: "input_audio", unit: "second", price: 0.8 / 3600 }],
    });
    expect(catalog.get("doubao/bigmodel")?.pricing.media?.billing?.roundingSeconds).toBeUndefined();
    expect(
      catalog.get("doubao/seed-tts-2.0")?.pricing.media?.billing?.usdPerCurrencyUnit,
    ).toBeGreaterThan(0);
  });

  it("registers Ark models in dedicated lanes without chat fallback or invented prices", () => {
    const cfg = loadConfig({ configDir, env: {} });
    const ark = cfg.providers.find((p) => p.type === "ark");
    expect(ark?.api_key_env).toBe("ARK_API_KEY");
    expect(ark?.models).toHaveLength(6);
    const capabilities = CapabilitiesOverrideSchema.parse(readYaml("capabilities.yaml"));
    for (const [lane, alias, capability] of [
      ["seedream-flash", "ark/seedream-5.0-flash", "outputImage"],
      ["seedream-pro", "ark/seedream-5.5", "outputImage"],
      ["seedance-video", "ark/seedance-2.5", "outputVideo"],
      ["seedance-video-flash", "ark/seedance-2.5-flash", "outputVideo"],
      ["seed3d", "ark/seed3d-2.0", "outputThreeD"],
    ] as const) {
      expect(expandLaneChain(lane, cfg.lanes ?? {})).toEqual(
        lane === "seedream-pro" ? [alias, "ark/seedream-5.0-pro"] : [alias],
      );
      expect(capabilities[alias]?.[capability]).toBe(true);
    }
    expect(expandLaneChain("balanced", cfg.lanes ?? {}).some((a) => a.startsWith("ark/"))).toBe(
      false,
    );
  });

  it("replaces retired GPT lanes with ordered GPT-6 tiers and preserves client aliases", () => {
    const cfg = loadConfig({ configDir, env: {} });
    const lanes = cfg.lanes ?? {};
    const aliases = cfg.model_aliases ?? {};
    const replacements = {
      "gpt-6-astra": "gpt-astra",
      "gpt-6-sol": "gpt-sol",
      "gpt-5.6": "gpt-astra",
      "gpt-5.6-sol": "gpt-astra",
      "gpt-5.6-terra": "gpt-sol",
      "gpt-5.6-luna": "gpt-luna",
      "gpt-5.4-mini": "gpt-luna",
    };
    expect(
      Object.keys(lanes).filter((name) =>
        ["gpt-astra", "gpt-luna", "gpt-sol", "gpt-terra"].includes(name),
      ),
    ).toEqual(["gpt-astra", "gpt-luna", "gpt-sol", "gpt-terra"]);
    for (const [old, current] of Object.entries(replacements)) {
      expect(lanes).not.toHaveProperty(old);
      expect(resolveModelAlias(old, aliases)).toBe(current);
      expect(resolveModelAlias(`${old}-20260101`, aliases)).toBe(current);
      if (old === "gpt-6-sol" || old === "gpt-6-astra") {
        expect(resolveModelAlias(`openai.${old}`, aliases)).toBe(current);
        expect(resolveModelAlias(`openai.${old}-20260101`, aliases)).toBe(current);
      }
      const upstreamModels: Record<string, string> = {
        "gpt-astra": "gpt-6.3-astra",
        "gpt-luna": "gpt-6-luna",
        "gpt-sol": "gpt-6.1-sol",
      };
      const upstream = upstreamModels[current];
      expect(expandLaneChain(current, lanes)[0]).toBe(`openai-codex/${upstream}`);
    }
    const priorityLanes = ["economy", "balanced", "premium"];
    const functionalLanes = [
      "coding",
      "json",
      "tool_use",
      "transcription-file",
      "transcription-short",
      "vision",
    ];
    const leadingLanes = [...priorityLanes, ...functionalLanes];
    expect(Object.keys(lanes)).toEqual([
      ...leadingLanes,
      ...Object.keys(lanes).filter((name) => !leadingLanes.includes(name)),
    ]);
    for (const [model, lane] of Object.entries({
      "gpt-6.3-astra": "gpt-astra",
      "gpt-6-luna": "gpt-luna",
      "gpt-6.1-sol": "gpt-sol",
      "gpt-6.1-terra": "gpt-terra",
    })) {
      expect(lanes).not.toHaveProperty(model);
      for (const alias of [
        model,
        `${model}-20261027`,
        `openai.${model}`,
        `openai.${model}-20261027`,
        lane,
      ]) {
        expect(resolveModelAlias(alias, aliases)).toBe(lane);
      }
      expect(expandLaneChain(lane, lanes)[0]).toBe(`openai-codex/${model}`);
    }
    expect(lanes).not.toHaveProperty("gpt-5.4");
    expect(resolveModelAlias("gpt-5.4", aliases)).toBe("premium");
    for (const name of Object.keys(lanes)) {
      const chain = expandLaneChain(name, lanes);
      expect(chain.some((model) => /gpt-5\.(4|6)/.test(model))).toBe(false);
      if (name !== "gpt-terra") {
        expect(chain).not.toContain("openai-codex/gpt-6.1-terra");
      }
      expect(new Set(chain).size).toBe(chain.length);
    }
    expect(validateModelAliasTargets(aliases, Object.keys(lanes))).toEqual([]);
  });

  it("parse and merge into a valid HelmConfig", () => {
    const merged = {
      server: readYaml("server.yaml"),
      auth: readYaml("auth.yaml"),
      ...(readYaml("providers.yaml") as Record<string, unknown>),
      runtime: readYaml("runtime.yaml"),
    };
    const res = HelmConfigSchema.safeParse(merged);
    expect(res.success).toBe(true);
  });

  it("providers.yaml references credentials by env var name, never plaintext", () => {
    const raw = readFileSync(join(configDir, "providers.yaml"), "utf8");
    expect(raw).toContain("api_key_env");
    // no plaintext credential field
    expect(/api_key\s*:/.test(raw)).toBe(false);
    expect(raw).not.toContain("sk-");
  });

  it(".env.example documents Admin and blank optional provider variables", () => {
    const env = readFileSync(join(repoRoot, ".env.example"), "utf8");
    expect(env).toContain("HELM_ADMIN_USER");
    expect(env).toContain("HELM_ADMIN_PASSWORD");
    for (const name of [
      "DEEPSEEK_API_KEY",
      "ANTHROPIC_API_KEY",
      "ZENMUX_API_KEY",
      "OPENROUTER_API_KEY",
      "OPENAI_API_KEY",
      "GEMINI_API_KEY",
    ]) {
      expect(env).toMatch(new RegExp(`^${name}=$`, "m"));
    }
    expect(env).not.toMatch(/^(?!HELM_)[A-Z][A-Z0-9_]*_API_KEY=.+$/m);
  });

  it("loadConfig consumes the samples and returns a typed Config", () => {
    const cfg = loadConfig({ configDir, env: {} });
    expect(cfg.auth.require_api_key).toBe(true);
    expect(cfg.server.port).toBe(8080);
    expect(cfg.providers[0]?.api_key_env).toBe("DEEPSEEK_API_KEY");
    expect(cfg.providers[0]?.map_developer_role_to_system).toBe(true);
  });

  it("loads the shipped lanes.yaml (economy/balanced/premium + task lanes)", () => {
    const cfg = loadConfig({ configDir, env: {} });
    const lanes = cfg.lanes;
    if (lanes === undefined) throw new Error("config/lanes.yaml must load into config.lanes");
    // quality/cost lanes (balanced is the classification fallback terminal)
    expect(lanes.economy).toBeDefined();
    expect(lanes.balanced).toBeDefined();
    expect(lanes.premium).toBeDefined();
    expect(lanes).not.toHaveProperty("grok-composer-canary");
    expect(JSON.stringify(lanes)).not.toContain("zenmux-anthropic/claude-sonnet-4.6");
    expect(JSON.stringify(lanes)).not.toContain("zenmux-anthropic/claude-opus-4.8");
    expect(JSON.stringify(lanes)).not.toContain("zenmux/gpt-5.5");
    expect(JSON.stringify(lanes)).not.toContain("openai/gpt-5");
    expect(lanes.economy?.primary).toBe("gpt-luna");
    expect(lanes.economy?.fallback.slice(0, 5)).toEqual([
      "claude-haiku",
      "grok",
      "openrouter/deepseek-v4.1-flash-1017",
      "openrouter/auto",
      "zenmux/auto",
    ]);
    expect(lanes.balanced?.primary).toBe("gpt-sol");
    expect(lanes.balanced?.fallback.slice(0, 5)).toEqual([
      "claude-sonnet",
      "grok",
      "openrouter/deepseek-v4-pro-0813",
      "zenmux/auto",
      "openrouter/auto",
    ]);
    expect(lanes.balanced?.fallback).not.toContain("anthropic/claude-sonnet-4-6");
    expect(lanes.premium?.primary).toBe("gpt-astra");
    expect(lanes.premium?.fallback).toEqual(["grok", "claude-opus", "balanced"]);
    expect(lanes.grok).toMatchObject({ primary: "xai/grok-4.7", fallback: [] });
    expect(lanes["grok-fast"]).toMatchObject({ primary: "xai/grok-4.7-build-fast", fallback: [] });
    // task lanes
    expect(lanes.coding?.fallback).toEqual(["premium", "balanced"]);
    expect(lanes.json?.constraints.require_json).toBe(true);
    // JSON stays subscription-first, with schema-capable fallbacks and a
    // capability filter that prunes incompatible candidates and auto tails.
    expect(lanes.json?.primary).toBe("gpt-sol");
    expect(lanes.json?.fallback).toEqual([
      "claude-sonnet",
      "openrouter/deepseek-v4.1-flash-1017",
      "balanced",
    ]);
    expect(lanes.vision?.constraints.require_vision).toBe(true);
    expect(lanes.vision?.primary).toBe("gpt-sol");
    expect(lanes.vision?.fallback).toEqual(["grok", "claude-sonnet", "claude-opus"]);
    expect(lanes.tool_use?.constraints.require_tools).toBe(true);
  });

  it("loads the shipped model-aliases.yaml with every target a real shipped lane or auto", () => {
    const cfg = loadConfig({ configDir, env: {} });
    const aliases = cfg.model_aliases;
    if (aliases === undefined) throw new Error("config/model-aliases.yaml must load");
    // Covers the Claude Code default (claude-opus-4-8 -> a lane), proving the shim.
    const laneNames = Object.keys(cfg.lanes ?? {});
    const opusTarget = resolveModelAlias("claude-opus-4-8", aliases);
    expect(opusTarget && laneNames.includes(opusTarget)).toBe(true);
    for (const model of [
      "claude-sonnet-5",
      "claude-sonnet-5-6",
      "claude-sonnet-5.6",
      "claude-sonnet-5-5",
      "claude-sonnet-5.5",
      "claude-sonnet-5-5-20260928",
    ]) {
      expect(resolveModelAlias(model, aliases)).toBe("claude-sonnet");
    }
    // The small/fast background model maps to the dedicated claude-haiku lane even
    // with a date suffix (the common dated Haiku id shape) — the haiku-specific glob
    // wins over the broad claude-* catch-all (which still falls through to balanced).
    expect(resolveModelAlias("claude-3-5-haiku-20241022", aliases)).toBe("claude-haiku");
    // GPT families route to their dedicated vendor-family lanes. The cheap mini must
    // NOT be swallowed by the broad `gpt-5*` -> premium catch-all (longest-literal
    // wins): a dated mini id still lands on the cheap GPT-6 Luna lane.
    expect(resolveModelAlias("gpt-5.6", aliases)).toBe("gpt-astra");
    expect(resolveModelAlias("gpt-5.6-sol", aliases)).toBe("gpt-astra");
    expect(resolveModelAlias("gpt-5.6-sol-20260710", aliases)).toBe("gpt-astra");
    expect(resolveModelAlias("gpt-5.6-terra", aliases)).toBe("gpt-sol");
    expect(resolveModelAlias("gpt-5.6-terra-20260710", aliases)).toBe("gpt-sol");
    expect(resolveModelAlias("gpt-5.6-luna", aliases)).toBe("gpt-luna");
    expect(resolveModelAlias("gpt-5.6-luna-20260710", aliases)).toBe("gpt-luna");
    expect(resolveModelAlias("gpt-5.6-20260710", aliases)).toBe("gpt-astra");
    expect(resolveModelAlias("openai.gpt-5.6", aliases)).toBe("gpt-astra");
    expect(resolveModelAlias("openai.gpt-5.6-sol", aliases)).toBe("gpt-astra");
    expect(resolveModelAlias("openai.gpt-5.6-terra", aliases)).toBe("gpt-sol");
    expect(resolveModelAlias("openai.gpt-5.6-luna", aliases)).toBe("gpt-luna");
    expect(resolveModelAlias("openai.gpt-5.6-20260710", aliases)).toBe("gpt-astra");
    expect(resolveModelAlias("gpt-5.4", aliases)).toBe("premium");
    // RETIRED gpt-5.5 has no mapping of its own, so a client still pinning it falls
    // through `gpt-5*` onto premium — degraded, never a 400 unknown model.
    expect(resolveModelAlias("gpt-5.5", aliases)).toBe("premium");
    expect(resolveModelAlias("gpt-5.4-mini", aliases)).toBe("gpt-luna");
    expect(resolveModelAlias("gpt-5.4-mini-2026-01-01", aliases)).toBe("gpt-luna");
    // The shipped aliases must validate against the SHIPPED lanes (no drift): every
    // target is a configured lane or "auto", or the gateway would refuse to boot.
    expect(validateModelAliasTargets(aliases, laneNames)).toEqual([]);
  });

  it("loads the shipped GPT vendor-family lanes leading with the real Codex models", () => {
    const cfg = loadConfig({ configDir, env: {} });
    const lanes = cfg.lanes;
    if (lanes === undefined) throw new Error("config/lanes.yaml must load into config.lanes");
    // The `deepseek-responses` rung is the only STATIC same-protocol fallback these
    // Codex-serving lanes have. It was pulled on 2026-09-17 after production leaked
    // raw DSML markers, then restored the same day once the real cause was isolated:
    // DeepSeek rejects any `custom` tool not named `apply_patch`, so a Codex code-mode
    // tool (`exec`) could not be declared while its calls were still replayed in the
    // transcript — and a model shown calls to an undeclared tool abandons the protocol
    // and types the call out in its own notation. The fix is the provider's
    // `translateUnsupportedCustomTools` contract, not removing the rung.
    const deepseek = "deepseek-responses/deepseek-flash";
    expect(lanes["gpt-sol"]?.primary).toBe("openai-codex/gpt-6.1-sol");
    expect(lanes["gpt-sol"]?.fallback).toEqual([deepseek, "balanced"]);
    expect(lanes["gpt-terra"]?.primary).toBe("openai-codex/gpt-6.1-terra");
    expect(lanes["gpt-terra"]?.fallback).toEqual([deepseek, "balanced"]);
    expect(lanes["gpt-luna"]?.primary).toBe("openai-codex/gpt-6-luna");
    expect(lanes["gpt-luna"]?.fallback).toEqual([deepseek, "economy"]);
    expect(lanes["gpt-astra"]?.primary).toBe("openai-codex/gpt-6.3-astra");
    expect(lanes["gpt-astra"]?.fallback).toEqual([deepseek, "premium"]);
    // Always `deepseek-flash`: `deepseek-v4-pro` has no image input, so a vision
    // request skips the rung entirely and the fallback silently does nothing.
    expect(JSON.stringify(lanes)).not.toContain("deepseek-responses/deepseek-v4-pro");
    expect(lanes["gpt-image"]).toMatchObject({
      primary: "openai-codex/gpt-image-2",
      fallback: [],
    });
    expect(expandLaneChain("gpt-image", lanes)).toEqual(["openai-codex/gpt-image-2"]);
    const zenmux = cfg.providers.find((provider) => provider.name === "zenmux");
    expect(zenmux?.models).toContainEqual({
      alias: "gpt-image-2",
      provider_model: "openai/gpt-image-2",
    });
    expect(lanes["claude-haiku"]?.fallback).toEqual(["economy"]);
    expect(lanes["claude-sonnet"]?.primary).toBe("anthropic/claude-sonnet-5-6");
    expect(lanes["claude-sonnet"]?.fallback).toEqual(["balanced"]);
    for (const [name, id] of [
      ["anthropic-api", "claude-sonnet-5-6"],
      ["zenmux-anthropic", "anthropic/claude-sonnet-5.6"],
    ] as const) {
      expect(cfg.providers.find((p) => p.name === name)?.models).toContainEqual({
        alias: `${name}/${id.split("/").at(-1)}`,
        provider_model: id,
      });
    }
    for (const file of ["lanes.yaml", "providers.yaml"]) {
      expect(JSON.stringify(readYaml(file))).not.toMatch(/claude-sonnet-5[-.]5/);
    }
    for (const file of [
      "lanes.yaml",
      "capabilities.yaml",
      "pricing.yaml",
      "providers.yaml",
      "model-aliases.yaml",
    ]) {
      expect(JSON.stringify(readYaml(file))).not.toMatch(/claude-sonnet-5(?![-.\d])/);
    }
    // gpt-5.5 is RETIRED: no lane, no alias — a pinned `gpt-5.5` falls through the
    // `gpt-5*` glob onto `premium` instead of 400ing. Its pricing/capabilities
    // entries deliberately survive for historical cost reprice (see load.test.ts).
    expect(lanes).not.toHaveProperty("gpt-5.5");
  });

  it("uses the bundled subscription ceiling for each configured Codex text model", () => {
    const capabilities = CapabilitiesOverrideSchema.parse(readYaml("capabilities.yaml"));
    const catalog = CodexModelsResponseSchema.parse(
      JSON.parse(readFileSync(join(repoRoot, "apps/gateway/src/oauth/codex-models.json"), "utf8")),
    );
    for (const model of catalog.models) {
      const caps = capabilities[`openai-codex/${model.slug}`];
      if (caps && !caps.outputImage) {
        expect(caps.maxContextTokens, model.slug).toBe(
          model.max_context_window ?? model.context_window,
        );
      }
    }
  });

  it("ships the GPT-5.6 subscription alias and supported reasoning levels", () => {
    const capabilities = CapabilitiesOverrideSchema.parse(readYaml("capabilities.yaml"));
    const sol = capabilities["openai-codex/gpt-5.6-sol"];
    const terra = capabilities["openai-codex/gpt-5.6-terra"];
    const luna = capabilities["openai-codex/gpt-5.6-luna"];

    expect(capabilities["openai-codex/gpt-5.6"]?.maxContextTokens).toBe(872_000);
    expect(sol?.reasoningEffort?.openaiReasoning?.levels).not.toContain("ultra");
    expect(terra?.reasoningEffort?.openaiReasoning?.levels).not.toContain("ultra");
    expect(luna?.reasoningEffort?.openaiReasoning?.levels).not.toContain("ultra");
  });

  it("does not forward per-turn effort to Anthropic Opus 4.8", () => {
    const capabilities = CapabilitiesOverrideSchema.parse(readYaml("capabilities.yaml"));
    expect(capabilities["anthropic/claude-opus-4-8"]?.reasoningEffort).toMatchObject({
      anthropicOutputConfig: { supported: false },
    });
  });

  it("ships fail-closed Grok Imagine media capabilities and dedicated lanes", () => {
    const cfg = loadConfig({ configDir, env: {} });
    const capabilities = CapabilitiesOverrideSchema.parse(readYaml("capabilities.yaml"));
    const lanes = cfg.lanes;
    if (lanes === undefined) throw new Error("config/lanes.yaml must load into config.lanes");

    expect(capabilities["xai/grok-imagine-image-quality"]?.outputImage).toBe(true);
    expect(capabilities["xai/grok-imagine-image-quality"]?.outputVideo).toBeUndefined();
    for (const model of ["grok-imagine-video-1.5-preview", "grok-imagine-video"]) {
      expect(capabilities[`xai/${model}`]?.outputVideo).toBe(true);
      expect(capabilities[`xai/${model}`]?.outputImage).toBeUndefined();
      expect(lanes[model]?.primary).toBe("xai/grok-imagine-video-1.5");
      expect(lanes[model]?.fallback).toEqual(
        model === "grok-imagine-video" ? ["xai/grok-imagine-video"] : [],
      );
    }
    expect(lanes["grok-imagine-image-quality"]?.primary).toBe("xai/grok-imagine-image-2.0");
    expect(lanes["grok-imagine-image-quality"]?.fallback).toEqual([]);
  });

  it("routes bare Grok ids onto grok lanes without swallowing Imagine/video", () => {
    // Production bbcd8800: allow_custom_model key sent grok-4.6 and 400ed
    // unknown model or lane — the grok lane exists, but no alias glob caught
    // versioned chat ids. Catch-all grok* must not steal Imagine/video lanes.
    const cfg = loadConfig({ configDir, env: {} });
    const aliases = cfg.model_aliases;
    if (aliases === undefined) throw new Error("config/model-aliases.yaml must load");
    expect(resolveModelAlias("grok-4.7", aliases)).toBe("grok");
    expect(resolveModelAlias("grok-4.7-build-fast", aliases)).toBe("grok-fast");
    expect(resolveModelAlias("grok-4.6", aliases)).toBe("grok");
    expect(resolveModelAlias("grok-4.5", aliases)).toBe("grok");
    expect(resolveModelAlias("grok-composer-2.5-fast", aliases)).toBe("grok");
    expect(resolveModelAlias("grok-imagine-image-quality", aliases)).toBe(
      "grok-imagine-image-quality",
    );
    expect(resolveModelAlias("grok-imagine-image", aliases)).toBe("grok-imagine-image-quality");
    expect(resolveModelAlias("grok-imagine-video", aliases)).toBe("grok-imagine-video");
    // Stable 1.5 is grok-build's current wire id for both image_to_video and
    // reference_to_video. It must NOT fall through grok-imagine-video* onto the
    // prompt-only / extension lane. Helm already rewrites this id onto the
    // 1.5-preview capability pool on the video path; the alias map must match.
    expect(resolveModelAlias("grok-imagine-video-1.5", aliases)).toBe(
      "grok-imagine-video-1.5-preview",
    );
    expect(resolveModelAlias("grok-imagine-video-1.5-preview", aliases)).toBe(
      "grok-imagine-video-1.5-preview",
    );
    expect(validateModelAliasTargets(aliases, Object.keys(cfg.lanes ?? {}))).toEqual([]);
  });

  it("routes bare Gemini ids onto the gemini vendor-family lanes (pro vs flash vs catch-all)", () => {
    const cfg = loadConfig({ configDir, env: {} });
    const lanes = cfg.lanes;
    const aliases = cfg.model_aliases;
    if (lanes === undefined) throw new Error("config/lanes.yaml must load into config.lanes");
    if (aliases === undefined) throw new Error("config/model-aliases.yaml must load");
    // Vendor-family lanes LEAD with the NATIVE Gemini wire (`zenmux-vertex/*`,
    // type: gemini) so a Gemini-CLI request passes through verbatim (issue #217).
    // The OpenAI-compat `zenmux/gemini-*` aliases were removed as redundant (same
    // upstream), so the lane degrades straight to the generic quality lane.
    expect(lanes["gemini-pro"]?.primary).toBe("zenmux-vertex/gemini-4-carbon");
    expect(lanes["gemini-pro"]?.fallback).toEqual(["premium"]);
    expect(lanes["gemini-flash"]?.primary).toBe("zenmux-vertex/gemini-4-hydrogen");
    expect(lanes["gemini-flash"]?.fallback).toEqual(["balanced"]);
    expect(resolveModelAlias("gemini-4-carbon", aliases)).toBe("gemini-pro");
    expect(resolveModelAlias("gemini-4-hydrogen", aliases)).toBe("gemini-flash");
    expect(lanes["gemini-image"]?.primary).toBe("google/gemini-nano-banana-3");
    expect(lanes["gemini-image"]?.fallback).toEqual(["gemini-nano-banana-3"]);
    expect(lanes["wan-video"]?.primary).toBe("bailian/happywan");
    expect(lanes["transcription-short"]?.primary).toBe("bailian/qwen-audio-3.1-asr-flash");
    expect(lanes["transcription-file"]?.primary).toBe("bailian/qwen-audio-3.1-asr-flash-filetrans");
    // Longest-literal wins: `*flash-lite*` (cheap lite tier -> economy) beats `*flash*`,
    // which beats the `gemini-*` catch-all; the middle `*` absorbs the version + any
    // -preview/-latest suffix.
    expect(resolveModelAlias("gemini-3.1-pro-preview", aliases)).toBe("gemini-pro");
    expect(resolveModelAlias("gemini-2.5-pro", aliases)).toBe("gemini-pro");
    expect(resolveModelAlias("gemini-3.5-flash", aliases)).toBe("gemini-flash");
    // flash-lite is the cheap tier: any version routes straight to `economy`, NOT the
    // full-flash lane — version-resilient, so a future 3.2/4 id needs no config edit.
    expect(resolveModelAlias("gemini-3.1-flash-lite", aliases)).toBe("economy");
    expect(resolveModelAlias("gemini-4-flash-lite", aliases)).toBe("economy");
    // An id matching neither tier falls through the catch-all to balanced.
    expect(resolveModelAlias("gemini-embedding-001", aliases)).toBe("balanced");
  });

  it("does NOT map gemini image ids onto chat lanes (image gen uses the images endpoint)", () => {
    const cfg = loadConfig({ configDir, env: {} });
    const lanes = cfg.lanes;
    const aliases = cfg.model_aliases;
    if (lanes === undefined) throw new Error("config/lanes.yaml must load into config.lanes");
    if (aliases === undefined) throw new Error("config/model-aliases.yaml must load");
    // Image gen is served ONLY by POST /v1/images/generations (it resolves the bare
    // `gemini-*-image` alias via the provider registry, not via lanes). There is no
    // image lane; on the CHAT surface a gemini image id just matches the generic
    // text flash/pro glob (harmless — image clients use the images endpoint).
    expect(lanes["gemini-flash-image"]).toBeUndefined();
    expect(lanes["gemini-pro-image"]).toBeUndefined();
    expect(resolveModelAlias("gemini-3.1-flash-image", aliases)).toBe("gemini-flash");
    expect(resolveModelAlias("gemini-3-pro-image", aliases)).toBe("gemini-pro");
    expect(validateModelAliasTargets(aliases, Object.keys(lanes))).toEqual([]);
  });

  it("loads the shipped claude-fable vendor-family lane (Fable 5.1 primary, legacy fallback)", () => {
    const cfg = loadConfig({ configDir, env: {} });
    const lanes = cfg.lanes;
    const aliases = cfg.model_aliases;
    if (lanes === undefined) throw new Error("config/lanes.yaml must load into config.lanes");
    if (aliases === undefined) throw new Error("config/model-aliases.yaml must load");
    // Mirrors claude-opus exactly: LEADS with the native Anthropic OAuth alias and
    // degrades straight into the GPT-led `premium` chain (no static Fable mirror is
    // wired), so an unconnected `anthropic/*` candidate fails OPEN to `premium`.
    expect(lanes["claude-fable"]?.primary).toBe("anthropic/claude-fable-5-1");
    expect(lanes["claude-fable"]?.fallback).toEqual(["anthropic/claude-fable-5", "premium"]);
    // A bare / dated Fable id routes to the dedicated lane: the `claude-fable-*` glob
    // (longest literal) beats the broad `claude-*` -> balanced catch-all.
    expect(resolveModelAlias("claude-fable-5-1", aliases)).toBe("claude-fable");
    expect(resolveModelAlias("claude-fable-5-1-20260115", aliases)).toBe("claude-fable");
    // No drift: the shipped aliases still validate against the shipped lanes.
    expect(validateModelAliasTargets(aliases, Object.keys(lanes))).toEqual([]);
  });

  it("loads the shipped policies.yaml as first-match rules", () => {
    const cfg = loadConfig({ configDir, env: {} });
    const ids = cfg.policies.policies.map((p) => p.id);
    expect(ids).toContain("coding_complex_to_coding_lane");
    expect(ids).toContain("json_constrained_to_json_lane");
    // first-match ordering (eval-v2 port 2026-05-31): the JSON output contract
    // dominates the soft cost/quality steering rules, so json_constrained is the
    // FIRST policy. Specific-before-general within a task: coding_complex precedes
    // the coding_simple→economy rule so complex coding is never down-routed.
    expect(cfg.policies.policies[0]?.use_lane).toBe("json");
    expect(ids.indexOf("coding_simple_to_economy")).toBeLessThan(
      ids.indexOf("coding_complex_to_coding_lane"),
    );
  });

  it("lanes.yaml is genuinely schema-constrained (a bad lane fails the merge)", () => {
    const lanes = readYaml("lanes.yaml") as Record<string, unknown>;
    const broken = {
      server: readYaml("server.yaml"),
      auth: readYaml("auth.yaml"),
      ...(readYaml("providers.yaml") as Record<string, unknown>),
      runtime: readYaml("runtime.yaml"),
      lanes: { ...lanes, broken_lane: { primary: "" } }, // empty primary -> invalid
    };
    expect(HelmConfigSchema.safeParse(broken).success).toBe(false);
  });

  it("the samples are genuinely schema-constrained (breaking one fails)", () => {
    const broken = {
      server: readYaml("server.yaml"),
      auth: { ...(readYaml("auth.yaml") as Record<string, unknown>), require_api_key: "yes" },
      ...(readYaml("providers.yaml") as Record<string, unknown>),
      runtime: readYaml("runtime.yaml"),
    };
    expect(HelmConfigSchema.safeParse(broken).success).toBe(false);
  });
});
