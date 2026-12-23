import { describe, expect, it } from "vitest";
import { computeCostUsd } from "../catalog/cost.js";
import { loadRuntimeCatalog } from "../catalog/load.js";
import { expandLaneChain } from "../lanes/expand-chain.js";
import { loadConfig } from "./loader.js";

const config = loadConfig({ configDir: "config", env: {} });
const catalog = loadRuntimeCatalog({ configDir: "config" });
const flash = "kimi/k3.2-flash[1m]";
const pro = "kimi/k3.1-pro[1m]";

describe("Kimi Code subscription", () => {
  it("uses Flash first and Pro second without requiring credentials at startup", () => {
    expect(expandLaneChain("kimi", config.lanes ?? {})).toEqual([flash, pro]);
    const provider = config.providers.find((p) => p.name === "kimi");
    expect(provider).toMatchObject({
      api_key_env: "KIMI_API_KEY",
      type: "openai",
      base_url: "https://api.kimi.ai/coding/v1",
    });
    expect(provider?.models).toEqual(
      expect.arrayContaining([
        { alias: flash, provider_model: "k3.2-flash" },
        { alias: pro, provider_model: "k3.1-pro" },
      ]),
    );
    const routes = config.native_endpoints?.filter(
      (r) => r.provider === "kimi" && r.base_url === provider?.base_url,
    );
    expect(routes?.map((r) => r.path).sort()).toEqual(["/coding", "/coding/v1"]);
    for (const r of routes ?? [])
      expect(r.models).toEqual(expect.arrayContaining(["k3.2-flash", "k3.1-pro"]));
  });

  it("uses subscription effort levels and full-context Flash pricing", () => {
    const model = catalog.get(flash);
    expect(model?.capabilities).toMatchObject({
      maxContextTokens: 1048576,
      supportsVision: true,
      modalities: ["video"],
      supportsStreaming: true,
      supportsTools: true,
      jsonOutput: "schema",
      reasoningEffort: {
        openaiReasoning: { levels: ["low", "high", "max"], map: { medium: "high", xhigh: "max" } },
      },
      requestCompatibility: { openaiChat: { maxTokensField: "max_completion_tokens" } },
    });
    expect(model?.pricing).toMatchObject({
      inputPerMTokUsd: 0.3,
      outputPerMTokUsd: 1.2,
      cacheReadPerMTokUsd: 0.006,
      cacheWritePerMTokUsd: 0.3,
      cacheWrite1hPerMTokUsd: 0.6,
    });
    expect(
      computeCostUsd(model?.pricing, {
        promptTokens: 100000,
        completionTokens: 10000,
        cachedPromptTokens: 10000,
        cacheCreationPromptTokens: 30000,
        cacheCreation1hPromptTokens: 10000,
        cacheCreation5mPromptTokens: 20000,
      }),
    ).toBeCloseTo(0.04206, 8);
    expect(catalog.get(pro)?.pricing).toMatchObject({
      inputPerMTokUsd: 2,
      outputPerMTokUsd: 10,
      cacheReadPerMTokUsd: 0.2,
      cacheWritePerMTokUsd: 2,
      cacheWrite1hPerMTokUsd: 4,
    });
  });
});
