import { describe, expect, it } from "vitest";
import { computeCostUsd, resolveCostUsd } from "../catalog/cost.js";
import { loadRuntimeCatalog } from "../catalog/load.js";
import { expandLaneChain } from "../lanes/expand-chain.js";
import { resolveModelAlias } from "../routing/model-alias.js";
import { loadConfig } from "./loader.js";

const config = loadConfig({ configDir: "config", env: {} });
const catalog = loadRuntimeCatalog({ configDir: "config" });
const model = "gpt-6.3-astra";

describe("GPT-6.3 Astra", () => {
  it("routes versioned ids to the Astra family lane and registers the official API model", () => {
    expect(config.lanes?.[model]).toBeUndefined();
    for (const id of [
      model,
      `openai.${model}`,
      `${model}-2026-12-11`,
      `openai.${model}-2026-12-11`,
    ]) {
      expect(resolveModelAlias(id, config.model_aliases)).toBe("gpt-astra");
    }
    expect(expandLaneChain("gpt-astra", config.lanes ?? {})[0]).toBe(`openai-codex/${model}`);
    expect(
      config.providers.find((provider) => provider.name === "openai-responses")?.models,
    ).toContainEqual({
      alias: `openai/${model}`,
      provider_model: model,
    });
  });

  it.each([
    "openai",
    "openai-codex",
  ] as const)("loads %s capabilities and prices supported processing tiers", (provider) => {
    const entry = catalog.get(`${provider}/${model}`);
    expect(entry?.capabilities).toMatchObject({
      supportsTools: true,
      supportsVision: true,
      supportsStreaming: true,
      modalities: ["audio"],
      jsonOutput: "schema",
      maxContextTokens: provider === "openai" ? 1_050_000 : 872_000,
      maxOutputTokens: 128_000,
    });

    for (const [serviceTier, input, output] of [
      ["default", 8, 40],
      ["batch", 4, 20],
      ["fast", 16, 80],
      ["priority", 16, 80],
    ] as const) {
      const cost = computeCostUsd(entry?.pricing, {
        promptTokens: 272_000,
        completionTokens: 50,
        cachedPromptTokens: 200,
        cacheCreationPromptTokens: 100,
        serviceTier,
        inferenceGeo: "us",
      });
      const expected =
        (271_700 * input + 200 * input * 0.05 + 100 * input * 1.25 + 50 * output) * 1.1;
      expect(cost).toBeCloseTo(expected / 1_000_000, 12);
    }

    for (const [service_tier, factor] of [
      ["default", 1],
      ["priority", 2],
      ["fast", 2],
      ["batch", 0.5],
    ] as const) {
      for (const input_tokens of [272000, 272001]) {
        const cost = resolveCostUsd(entry?.pricing, {
          service_tier,
          usage: {
            input_tokens,
            output_tokens: 10,
            input_tokens_details: {
              cached_tokens: 100,
              cache_write_tokens: 50,
              cache_write_tokens_details: { ttl_30m_tokens: 20, ttl_12h_tokens: 30 },
            },
          },
        });
        const expected =
          ((input_tokens - 150) * 8 + 100 * 0.4 + 20 * 10 + 30 * 20) *
            (input_tokens > 272000 ? 2 : 1) +
          10 * (input_tokens > 272000 ? 60 : 40);
        expect(cost).toBeCloseTo((factor * expected) / 1e6, 12);
      }
    }
    expect(
      computeCostUsd(entry?.pricing, { promptTokens: 100, serviceTier: "ultrafast" }),
    ).toBeNull();
  });
});
