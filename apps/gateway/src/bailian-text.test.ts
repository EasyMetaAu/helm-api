import { buildModelsList, computeCostUsd, loadConfig, loadRuntimeCatalog } from "@helm/core";
import { describe, expect, it } from "vitest";
import { ManagedProviders } from "./managed-providers.js";

const config = loadConfig({ configDir: "config", env: {} });
const catalog = loadRuntimeCatalog({ configDir: "config" });
const plus = "bailian/qwen3.7-plus";
const max = "bailian/qwen4-max";
const flash = "bailian/qwen3.8-flash";
const fx = 0.1489915510209763;

describe("Beijing Bailian text catalog", () => {
  it("shows text aliases in admin and custom-model discovery, without lane membership", async () => {
    const data = new Map<string, string>();
    const manager = new ManagedProviders(
      {
        get: async (k) => data.get(k) ?? null,
        set: async (k, v) => {
          data.set(k, v);
        },
        compareAndSet: async (k, old, v) => {
          if ((data.get(k) ?? null) !== old) return false;
          data.set(k, v);
          return true;
        },
      },
      Buffer.alloc(32, 2),
      config.providers,
    );
    await manager.load();
    // A second prefix would bypass both alias blocks and the priced catalog.
    expect(manager.requiresRegisteredAlias("bailian-text", catalog)).toBe(true);
    expect(manager.requiresRegisteredAlias("openai", catalog)).toBe(false);
    expect(manager.providers().find((p) => p.name === "bailian-text")?.api_key_env).toBe(
      "BAILIAN_API_KEY",
    );
    const media = manager.describe().find((p) => p.id === "bailian");
    if (!media) throw new Error("Missing media provider");
    await manager.save({
      id: media.id,
      label: media.label,
      type: "bailian-media",
      base_url: media.base_url,
      media_account_id: media.media_account_id,
      models: media.models,
    });
    const text = manager.describe().find((p) => p.id === "bailian-text");
    expect(text).toMatchObject({
      type: "openai",
      base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      poolId: "bailian",
      models: [
        { alias: max, provider_model: "qwen4-max" },
        { alias: plus, provider_model: "qwen3.7-plus" },
        { alias: flash, provider_model: "qwen3.8-flash" },
      ],
    });
    const providers = manager.providers();
    const sibling = providers.find((p) => p.name === "bailian-text");
    // Even a newly managed, still-empty pool cannot revive the media env secret.
    expect(sibling?.api_key_env).toBeUndefined();
    expect(sibling?.api_key_pool).toMatchObject(
      providers.find((p) => p.name === "bailian")?.api_key_pool ?? {},
    );
    const providerAliases = providers.flatMap((p) => p.models.map((m) => m.alias));
    for (const allowCustomModel of [false, true]) {
      const list = buildModelsList({
        lanes: config.lanes ?? {},
        catalog,
        providerAliases,
        allowCustomModel,
      });
      const entries = list.data.filter((m) => [max, plus, flash].includes(m.id));
      expect(entries).toHaveLength(allowCustomModel ? 3 : 0);
      for (const entry of entries)
        expect(entry).toMatchObject({
          lanes: [],
          capabilities: {
            maxContextTokens: 1000000,
            maxOutputTokens: entry.id === max ? 262144 : 131072,
            ...(entry.id === max ? { maxOutputTokensWithoutThinking: 131072 } : {}),
            supportsTools: true,
            supportsVision: true,
            jsonOutput: "schema",
            supportsStreaming: true,
          },
          pricing: { inputPerMTokUsd: expect.any(Number) },
        });
    }
  });
  it("prices Max cached input at the full Beijing input rate without double billing", () => {
    const prices = catalog.get(max)?.pricing;
    expect(prices?.cacheReadPerMTokUsd).toBe(10 * fx);
    for (const cachedPromptTokens of [0, 1024, 980000]) {
      expect(
        computeCostUsd(prices, { promptTokens: 980000, cachedPromptTokens, completionTokens: 80 }),
      ).toBeCloseTo(((980000 * 10 + 80 * 30) * fx) / 1e6, 12);
    }
  });
  it("keeps the media host and credentials separate on a managed text region change", async () => {
    let saved: string | null = null;
    const manager = new ManagedProviders(
      {
        get: async () => saved,
        set: async (_, v) => {
          saved = v;
        },
        compareAndSet: async (_, old, v) => {
          if (saved !== old) return false;
          saved = v;
          return true;
        },
      },
      Buffer.alloc(32, 3),
      config.providers,
    );
    const media = manager.describe().find((p) => p.id === "bailian");
    const text = manager.describe().find((p) => p.id === "bailian-text");
    if (!media || !text) throw new Error("missing provider");
    await manager.save({
      id: media.id,
      label: media.label,
      type: media.type,
      models: media.models,
      base_url: media.base_url,
      media_account_id: media.media_account_id,
    });
    const original = manager.providers().find((p) => p.name === "bailian");
    expect(original?.api_key_pool?.id).toBe("bailian");
    const base_url = "https://llm-example.cn-shanghai.maas.aliyuncs.com/compatible-mode/v1";
    await manager.save({
      id: text.id,
      label: text.label,
      type: text.type,
      models: text.models,
      base_url,
    });
    await manager.load();
    expect(manager.providers().find((p) => p.name === "bailian")).toEqual(original);
    expect(manager.poolId(text.id)).toBe("bailian-text");
    expect(manager.describe().find((p) => p.id === text.id)).toMatchObject({
      base_url,
      poolId: "bailian-text",
      managed: true,
    });
    expect(manager.providers().find((p) => p.name === text.id)?.api_key_env).toBeUndefined();
  });
  it.each([
    [plus, 256000, 2, 8, 0.4, 2.5],
    [plus, 256001, 6, 24, 1.2, 7.5],
    [flash, 256001, 0.8, 2.7, 0.1, 1.25],
  ] as const)("uses full input count for %s at %i tokens", (alias, promptTokens, input, output, read, write) => {
    const pricing = catalog.get(alias)?.pricing;
    for (const [cachedPromptTokens, cacheCreationPromptTokens] of [
      [1024, 0],
      [0, 1024],
      [0, 0],
    ] as const) {
      const expected =
        (((promptTokens - cachedPromptTokens - cacheCreationPromptTokens) * input +
          cachedPromptTokens * read +
          cacheCreationPromptTokens * write +
          123 * output) *
          fx) /
        1e6;
      expect(
        computeCostUsd(pricing, {
          promptTokens,
          completionTokens: 123,
          cachedPromptTokens,
          cacheCreationPromptTokens,
        }),
      ).toBeCloseTo(expected, 12);
    }
  });
});
