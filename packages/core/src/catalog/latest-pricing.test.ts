import { describe, expect, it } from "vitest";
import { checkCapability } from "../capability/filter.js";
import { resolveCostUsd } from "./cost.js";
import { loadRuntimeCatalog } from "./load.js";

// Official price cards checked 2026-11-14:
// https://platform.claude.com/docs/en/about-claude/pricing
// https://developers.openai.com/api/docs/pricing
const catalog = loadRuntimeCatalog({ configDir: "config" });

describe("current model pricing", () => {
  it.each([
    "anthropic",
    "anthropic-api",
  ])("%s keeps newly priced Claude models usable", (provider) => {
    for (const model of ["claude-fable-5-2", "claude-mythos-5-2", "claude-haiku-5-5"]) {
      const entry = catalog.get(`${provider}/${model}`);
      expect(entry).toBeDefined();
      if (!entry) throw new Error("Missing catalog entry");
      const request = {
        needsTools: true,
        needsJson: true,
        needsResponseSchema: true,
        needsVision: true,
        needsStreaming: true,
        needsDocument: true,
        estimatedPromptTokens: 200_000,
        maxTokens: 128_000,
      };
      expect(checkCapability(entry.capabilities, request)).toEqual({ ok: true, skipReason: null });
      expect(
        checkCapability(entry.capabilities, { ...request, needsForcedToolChoice: true }).ok,
      ).toBe(model === "claude-haiku-5-5");
      expect(entry.capabilities.requestCompatibility?.anthropic).toEqual({
        unsupportedSamplingParameters: ["temperature", "top_p", "top_k"],
        unsupportedThinkingTypes:
          model === "claude-haiku-5-5" ? ["enabled"] : ["enabled", "disabled"],
      });
    }
  });
  it.each([
    "anthropic",
    "anthropic-api",
  ])("%s prices Fable/Mythos 5.2 with both cache durations, Fast and US inference", (provider) => {
    for (const model of ["claude-fable-5-2", "claude-mythos-5-2"]) {
      const pricing = catalog.get(`${provider}/${model}`)?.pricing;
      for (const [speed, multiplier] of [
        ["standard", 1],
        ["fast", 2],
      ] as const) {
        for (const [inference_geo, geo] of [
          ["global", 1],
          ["us", 1.1],
        ] as const) {
          expect(
            resolveCostUsd(pricing, {
              usage: {
                input_tokens: 600,
                cache_read_input_tokens: 300,
                cache_creation_input_tokens: 100,
                cache_creation: { ephemeral_5m_input_tokens: 60, ephemeral_1h_input_tokens: 40 },
                output_tokens: 200,
                speed,
                inference_geo,
              },
            }),
          ).toBeCloseTo(
            ((600 * 8 + 300 * 0.2 + 60 * 10 + 40 * 16 + 200 * 40) * multiplier * geo) / 1_000_000,
            12,
          );
        }
      }
    }
  });

  it.each([
    "anthropic",
    "anthropic-api",
  ])("%s prices Haiku 5.5 above 100K using the whole prompt including caches", (provider) => {
    const pricing = catalog.get(`${provider}/claude-haiku-5-5`)?.pricing;
    for (const prompt of [100_000, 100_001]) {
      for (const [inference_geo, geo] of [
        ["global", 1],
        ["us", 1.1],
      ] as const) {
        expect(
          resolveCostUsd(pricing, {
            usage: {
              input_tokens: prompt - 400,
              cache_read_input_tokens: 300,
              cache_creation_input_tokens: 100,
              cache_creation: { ephemeral_5m_input_tokens: 60, ephemeral_1h_input_tokens: 40 },
              output_tokens: 200,
              inference_geo,
            },
          }),
        ).toBeCloseTo(
          (((prompt - 400) * 0.1 + 300 * 0.01 + 60 * 0.125 + 40 * 0.2 + 200 * 0.5) *
            (prompt > 100_000 ? 5 : 1) *
            geo) /
            1_000_000,
          12,
        );
      }
    }
  });

  it.each([
    "anthropic",
    "anthropic-api",
  ])("%s uses Sonnet 5.6's 5%% cache-read rate", (provider) => {
    expect(
      resolveCostUsd(catalog.get(`${provider}/claude-sonnet-5-6`)?.pricing, {
        usage: { input_tokens: 0, cache_read_input_tokens: 1_000_000, output_tokens: 0 },
      }),
    ).toBeCloseTo(0.1, 12);
  });

  it.each([
    "openai",
    "openai-codex",
  ])("%s prices the current GPT lineup across context, speed and region", (provider) => {
    for (const [model, input, output, read] of [
      ["gpt-6-astra", 10, 50, 1],
      ["gpt-6.1-sol", 2, 10, 0.1],
      ["gpt-6.1-terra", 1, 5, 0.05],
      ["gpt-6-luna", 0.1, 0.5, 0.01],
    ] as const) {
      const pricing = catalog.get(`${provider}/${model}`)?.pricing;
      const tiers: [string, number][] = [
        ["default", 1],
        ["flex", 0.5],
        ["priority", 2],
        ["fast", 2],
      ];
      if (model === "gpt-6-astra" || model === "gpt-6.1-sol") tiers.push(["ultrafast", 6]);
      for (const [service_tier, multiplier] of tiers) {
        for (const prompt of [272_000, 272_001]) {
          for (const [inference_geo, geo] of [
            ["global", 1],
            ["us", 1.1],
            ["eu", 1.1],
          ] as const) {
            const context = prompt > 272_000 ? 2 : 1;
            expect(
              resolveCostUsd(pricing, {
                service_tier,
                usage: {
                  input_tokens: prompt,
                  input_tokens_details: { cached_tokens: 300, cache_write_tokens: 100 },
                  output_tokens: 200,
                  inference_geo,
                },
              }),
            ).toBeCloseTo(
              (((prompt - 400) * input * context +
                300 * read * context +
                100 * input * 1.25 * context +
                200 * output * (prompt > 272_000 ? 1.5 : 1)) *
                multiplier *
                geo) /
                1_000_000,
              12,
            );
          }
        }
      }
    }
  });
});

it("prices the 5.6 family and updated DeepSeek tiers consistently", () => {
  for (const prefix of ["openai", "openai-codex"])
    for (const [model, input, output] of [
      ["gpt-5.6-terra", 2, 12],
      ["gpt-5.6-luna", 0.2, 1.2],
      ["gpt-5.6-sol", 5, 30],
    ] as const) {
      const pricing = catalog.get(`${prefix}/${model}`)?.pricing;
      for (const [service_tier, mult] of [
        ["default", 1],
        ["fast", 2],
        ["priority", 2],
        ["batch", 0.5],
        ["flex", 0.5],
      ] as const) {
        expect(
          resolveCostUsd(pricing, {
            service_tier,
            usage: { input_tokens: 300000, output_tokens: 10 },
          }),
        ).toBeCloseTo(((300000 * input * 2 + 10 * output * 1.5) * mult) / 1e6, 10);
      }
    }
  for (const alias of [
    "deepseek/deepseek-v4-flash",
    "deepseek-responses/deepseek-flash",
    "deepseek-v4-flash",
  ])
    expect(catalog.get(alias)?.pricing).toMatchObject({
      inputPerMTokUsd: 0.3,
      outputPerMTokUsd: 1.2,
      cacheReadPerMTokUsd: 0.006,
    });
  for (const [, entry] of catalog)
    if (entry.pricing.media?.currency === "CNY")
      expect(entry.pricing.media.billing?.usdPerCurrencyUnit, entry.modelKey).toBeGreaterThan(0);
});

it("counts image output and distinguishes cached image inputs from text", () => {
  const body = { data: [{ url: "https://example.org/a" }, { url: "https://example.org/b" }] };
  expect(resolveCostUsd(catalog.get("xai/grok-imagine-image")?.pricing, body)).toBe(0.04);
  expect(
    resolveCostUsd(catalog.get("xai/grok-imagine-image")?.pricing, {
      ...body,
      usage: { cost: 0.027 },
    }),
  ).toBe(0.027);
  const usage = {
    input_tokens: 20,
    output_tokens: 5,
    input_tokens_details: {
      text_tokens: 8,
      image_tokens: 12,
      cached_tokens: 5,
      cached_tokens_details: { text_tokens: 2, image_tokens: 3 },
    },
  };
  for (const alias of [
    "openai/gpt-image-2",
    "openai-codex/gpt-image-2",
    "openai/gpt-image-2.6-sunburst",
    "gpt-image-2",
  ])
    expect(resolveCostUsd(catalog.get(alias)?.pricing, { usage })).toBeCloseTo(
      (6 * 5 + 9 * 8 + 2 * 1.25 + 3 * 2 + 5 * 30) / 1e6,
      12,
    );
});

it("checks all configured provider mappings and OpenRouter estimates against the published snapshot", async () => {
  const { loadConfig } = await import("../config/loader.js");
  const providers = loadConfig({ configDir: "config", env: {} }).providers;
  const missing = [];
  for (const { models } of providers)
    for (const { alias, provider_model } of models) {
      const prices = catalog.get(alias)?.pricing;
      if (prices?.media) {
        expect(prices.media.providerModel, alias).toEqual(provider_model);
        if (prices.media.currency === "CNY")
          expect(prices.media.billing?.usdPerCurrencyUnit, alias).toBeGreaterThan(0);
      } else if (prices?.inputPerMTokUsd == null || prices.outputPerMTokUsd == null)
        missing.push(alias);
    }
  expect(missing.sort()).toEqual([
    "openai/gpt-live-1-boulder-alpha",
    "openrouter/auto",
    "openrouter/jev-router",
    "zenmux/auto",
  ]);
  for (const [model, input, output, cache] of [
    ["deepseek-v4-pro", 0.888188, 1.5082, 0.2],
    ["deepseek-v4-pro-0813", 0.66, 1.98, 0.022],
    ["deepseek-v4-flash", 0.09, 0.18, 0.018],
    ["deepseek-v4.1-flash-1017", 0.045, 0.25, 0.0025],
  ] as const) {
    const prices = catalog.get("openrouter/" + model)?.pricing;
    expect(prices).toMatchObject({
      inputPerMTokUsd: input,
      outputPerMTokUsd: output,
      cacheReadPerMTokUsd: cache,
    });
    expect(resolveCostUsd(prices, { usage: { cost: 0.025 } })).toBe(0.025);
  }
});
