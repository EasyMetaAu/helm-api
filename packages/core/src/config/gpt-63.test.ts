import { describe, expect, it } from "vitest";
import { computeCostUsd } from "../catalog/cost.js";
import { loadRuntimeCatalog } from "../catalog/load.js";
import { expandLaneChain } from "../lanes/expand-chain.js";
import { resolveModelAlias } from "../routing/model-alias.js";
import { loadConfig } from "./loader.js";

const config = loadConfig({ configDir: "config", env: {} });
const catalog = loadRuntimeCatalog({ configDir: "config" });
const model = "gpt-6.3-astra";

describe("GPT-6.3 Astra", () => {
  it("routes explicit ids to the subscription lane and registers the official API model", () => {
    for (const id of [
      model,
      `openai.${model}`,
      `${model}-2026-12-11`,
      `openai.${model}-2026-12-11`,
    ]) {
      expect(resolveModelAlias(id, config.model_aliases)).toBe(model);
    }
    expect(expandLaneChain(model, config.lanes ?? {})[0]).toBe(`openai-codex/${model}`);
    expect(
      config.providers.find((provider) => provider.name === "openai-responses")?.models,
    ).toContainEqual({
      alias: `openai/${model}`,
      provider_model: model,
    });
  });

  it("upgrades the 6.2 Astra lane while keeping its client ids and fallback", () => {
    const legacy = "gpt-6.2-astra";
    for (const id of [legacy, `openai.${legacy}`, `${legacy}-2026-12-01`]) {
      expect(resolveModelAlias(id, config.model_aliases)).toBe(legacy);
    }
    expect(config.lanes?.[legacy]?.fallback).toEqual(["gpt-astra"]);
    expect(expandLaneChain(legacy, config.lanes ?? {})[0]).toBe(`openai-codex/${model}`);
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

    expect(
      computeCostUsd(entry?.pricing, { promptTokens: 100, serviceTier: "ultrafast" }),
    ).toBeNull();
  });
});
