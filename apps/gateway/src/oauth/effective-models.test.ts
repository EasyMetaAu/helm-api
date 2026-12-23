import {
  createSqliteDb,
  encryptSecret,
  SqliteConfigStore,
  SqliteOAuthTokenStore,
} from "@helm/core";
import { describe, expect, it } from "vitest";
import { setAccountSettings } from "./account-settings.js";
import type { CodexModelCatalog } from "./codex-model-catalog.js";
import {
  effectiveAccountModels,
  effectiveOAuthAliases,
  effectiveOAuthModelOptions,
} from "./effective-models.js";
import { createOAuthModelDiscoveryCache } from "./model-discovery-cache.js";

const KEY = Buffer.alloc(32, 7);
const ROUTABLE = new Set(["anthropic", "github-copilot", "openai-codex", "xai"]);

function makeStores(): { tokens: SqliteOAuthTokenStore; config: SqliteConfigStore } {
  const db = createSqliteDb(":memory:");
  return { tokens: new SqliteOAuthTokenStore(db), config: new SqliteConfigStore(db) };
}

async function bind(
  tokens: SqliteOAuthTokenStore,
  providerId: string,
  account: string,
  meta: Record<string, unknown> | null = null,
): Promise<void> {
  await tokens.upsert({
    providerId,
    account,
    accessEnc: encryptSecret("AT", KEY),
    refreshEnc: encryptSecret("RT", KEY),
    expiresAt: Date.now() + 3_600_000,
    meta: meta === null ? null : JSON.stringify(meta),
    updatedAt: 1,
  });
}

function codexCatalog(
  modelsByAccount: Record<
    string,
    Array<{ slug: string; priority?: number; visibility?: "list" | "hide" | "none" }>
  >,
): CodexModelCatalog {
  return {
    load: async () => null,
    snapshot: (key) => {
      const models = modelsByAccount[key.account];
      if (!models) return undefined;
      return {
        etag: null,
        source: "fresh-cache",
        models: models.map((model) => ({
          slug: model.slug,
          priority: model.priority ?? 1,
          visibility: model.visibility ?? "list",
        })),
      } as ReturnType<CodexModelCatalog["snapshot"]>;
    },
    resolve: () => undefined,
    listRoutable: () => null,
    observeEtag: async () => {},
  };
}

describe("effectiveAccountModels", () => {
  it("returns the saved enabledModels verbatim (incl. ids discovery never reported)", () => {
    expect(
      effectiveAccountModels(
        { enabledModels: ["claude-future-9", "claude-opus-4-6"] },
        "anthropic",
      ),
    ).toEqual(["claude-future-9", "claude-opus-4-6"]);
  });

  it("returns no models when auto discovery has no official snapshot", () => {
    expect(effectiveAccountModels({}, "anthropic")).toEqual([]);
  });

  it("uses the durable auto-discovery snapshot after the process cache is lost", () => {
    expect(
      effectiveAccountModels(
        { modelsMode: "auto", discoveredModels: ["claude-fable-5", "claude-sonnet-4-7"] },
        "anthropic",
      ),
    ).toEqual(["claude-fable-5", "claude-sonnet-4-7"]);
  });

  it("returns no xAI models when auto discovery has no official snapshot", () => {
    expect(effectiveAccountModels({}, "xai")).toEqual([]);
  });

  it("returns [] for an unknown provider with no curated set + no enabled list", () => {
    expect(effectiveAccountModels({}, "mystery")).toEqual([]);
  });

  it("keeps manual Codex ids but does not invent auto-mode entitlement", () => {
    expect(
      effectiveAccountModels(
        { modelsMode: "manual", enabledModels: ["gpt-6-astra"] },
        "openai-codex",
      ),
    ).toEqual(["gpt-6-astra"]);
    expect(effectiveAccountModels({}, "openai-codex")).toEqual([]);
  });
});

describe("effectiveOAuthAliases", () => {
  it("uses only server-synthesized xAI aliases and account provenance in the Lanes picker", async () => {
    const { tokens, config } = makeStores();
    await bind(tokens, "xai", "heavy-a");
    await bind(tokens, "xai", "heavy-b");
    await bind(tokens, "xai", "connected-but-not-synthesized");
    await setAccountSettings(config, KEY, "xai", "heavy-a", {
      modelsMode: "auto",
      discoveredModels: ["grok-stale-string-snapshot"],
    });
    const modelDiscoveryCache = createOAuthModelDiscoveryCache();
    await modelDiscoveryCache.load({ providerId: "xai", account: "heavy-b" }, async () => [
      "grok-stale-generic-cache",
    ]);

    await expect(
      effectiveOAuthModelOptions({ store: tokens, encKey: KEY }, config, ROUTABLE, {
        modelDiscoveryCache,
        xaiRuntimeModelOptions: () => [
          { alias: "xai/grok-runtime-only", accounts: ["heavy-b", "heavy-a"] },
        ],
      }),
    ).resolves.toEqual([{ alias: "xai/grok-runtime-only", accounts: ["heavy-a", "heavy-b"] }]);
  });

  it("emits provider/model aliases for every bound account's effective set, deduped + sorted", async () => {
    const { tokens, config } = makeStores();
    await bind(tokens, "anthropic", "default");
    await setAccountSettings(config, KEY, "anthropic", "default", {
      enabledModels: ["claude-opus-4-8", "claude-sonnet-4-6"],
    });
    await bind(tokens, "github-copilot", "mylukin");
    await setAccountSettings(config, KEY, "github-copilot", "mylukin", {
      enabledModels: ["gpt-5.4"],
    });
    const aliases = await effectiveOAuthAliases({ store: tokens, encKey: KEY }, config, ROUTABLE);
    expect(aliases).toEqual([
      "anthropic/claude-opus-4-8",
      "anthropic/claude-sonnet-4-6",
      "github-copilot/gpt-5.4",
    ]);
  });

  it("does not invent models for a bound account without an official snapshot", async () => {
    const { tokens, config } = makeStores();
    await bind(tokens, "anthropic", "default");
    const aliases = await effectiveOAuthAliases({ store: tokens, encKey: KEY }, config, ROUTABLE);
    expect(aliases).toEqual([]);
  });

  it("excludes providers NOT in the routable set (e.g. before its executor is wired)", async () => {
    const { tokens, config } = makeStores();
    await bind(tokens, "openai-codex", "default", { accountId: "acc-default" });
    await setAccountSettings(config, KEY, "openai-codex", "default", {
      modelsMode: "manual",
      enabledModels: ["gpt-5.6-sol"],
    });
    // Codex bound but not routable yet → no aliases.
    const aliases = await effectiveOAuthAliases(
      { store: tokens, encKey: KEY },
      config,
      new Set(["anthropic", "github-copilot"]),
    );
    expect(aliases).toEqual([]);
    // Once routable, it appears.
    const withCodex = await effectiveOAuthAliases(
      { store: tokens, encKey: KEY },
      config,
      ROUTABLE,
      {
        codexCatalog: codexCatalog({
          default: [{ slug: "gpt-5.6-sol" }],
        }),
      },
    );
    expect(withCodex).toEqual(["openai-codex/gpt-5.6-sol"]);
  });

  it("reflects a curation edit on the NEXT read (no caching/snapshot)", async () => {
    const { tokens, config } = makeStores();
    await bind(tokens, "anthropic", "default");
    await setAccountSettings(config, KEY, "anthropic", "default", { enabledModels: ["claude-a"] });
    expect(await effectiveOAuthAliases({ store: tokens, encKey: KEY }, config, ROUTABLE)).toEqual([
      "anthropic/claude-a",
    ]);
    await setAccountSettings(config, KEY, "anthropic", "default", {
      enabledModels: ["claude-a", "claude-b"],
    });
    expect(await effectiveOAuthAliases({ store: tokens, encKey: KEY }, config, ROUTABLE)).toEqual([
      "anthropic/claude-a",
      "anthropic/claude-b",
    ]);
  });
});

describe("effectiveOAuthModelOptions", () => {
  it("includes standalone image generation for auto-mode ChatGPT accounts", async () => {
    const { tokens, config } = makeStores();
    await bind(tokens, "openai-codex", "default", { accountId: "acc-default" });

    await expect(
      effectiveOAuthModelOptions({ store: tokens, encKey: KEY }, config, ROUTABLE, {
        codexCatalog: codexCatalog({ default: [{ slug: "gpt-5.6-sol" }] }),
      }),
    ).resolves.toEqual([
      { alias: "openai-codex/gpt-5.6", accounts: ["default"] },
      { alias: "openai-codex/gpt-5.6-sol", accounts: ["default"] },
      { alias: "openai-codex/gpt-image-2", accounts: ["default"] },
    ]);
  });

  it("projects verified xAI media aliases only from the synthesized runtime pool", async () => {
    const { tokens, config } = makeStores();
    await bind(tokens, "xai", "supergrok-a");

    await expect(
      effectiveOAuthModelOptions({ store: tokens, encKey: KEY }, config, ROUTABLE, {
        xaiRuntimeModelOptions: () => [
          { alias: "xai/grok-imagine-image-quality", accounts: ["supergrok-a"] },
          { alias: "xai/grok-imagine-video-1.5-preview", accounts: ["supergrok-a"] },
          { alias: "xai/grok-imagine-video", accounts: ["supergrok-a"] },
        ],
      }),
    ).resolves.toEqual([
      { alias: "xai/grok-imagine-image-quality", accounts: ["supergrok-a"] },
      { alias: "xai/grok-imagine-video", accounts: ["supergrok-a"] },
      { alias: "xai/grok-imagine-video-1.5-preview", accounts: ["supergrok-a"] },
    ]);
  });

  it.each([
    ["anthropic", "claude-fable-5"],
    ["github-copilot", "gpt-5.99-copilot"],
  ])("uses the discovered %s auto catalog instead of hard-coded picker fallbacks", async (providerId, remoteModel) => {
    const { tokens, config } = makeStores();
    await bind(tokens, providerId, "default");
    const modelDiscoveryCache = createOAuthModelDiscoveryCache();
    await modelDiscoveryCache.load({ providerId, account: "default" }, async () => [remoteModel]);

    await expect(
      effectiveOAuthModelOptions({ store: tokens, encKey: KEY }, config, ROUTABLE, {
        modelDiscoveryCache,
      }),
    ).resolves.toEqual([{ alias: `${providerId}/${remoteModel}`, accounts: ["default"] }]);
  });

  it("does not synthesize xAI picker entries from durable strings, generic cache, or curated fallback", async () => {
    const { tokens, config } = makeStores();
    await bind(tokens, "xai", "durable");
    await bind(tokens, "xai", "generic-cache");
    await bind(tokens, "xai", "curated-fallback");
    await setAccountSettings(config, KEY, "xai", "durable", {
      modelsMode: "auto",
      discoveredModels: ["grok-from-durable-string"],
    });
    const modelDiscoveryCache = createOAuthModelDiscoveryCache();
    await modelDiscoveryCache.load({ providerId: "xai", account: "generic-cache" }, async () => [
      "grok-from-generic-cache",
    ]);

    await expect(
      effectiveOAuthModelOptions({ store: tokens, encKey: KEY }, config, ROUTABLE, {
        modelDiscoveryCache,
        xaiRuntimeModelOptions: () => [],
      }),
    ).resolves.toEqual([]);
  });

  it("keeps non-xAI discovery behavior while xAI comes from synthesized runtime truth", async () => {
    const { tokens, config } = makeStores();
    await bind(tokens, "anthropic", "claude-account");
    await bind(tokens, "xai", "heavy");
    const modelDiscoveryCache = createOAuthModelDiscoveryCache();
    await modelDiscoveryCache.load(
      { providerId: "anthropic", account: "claude-account" },
      async () => ["claude-from-generic-cache"],
    );
    await modelDiscoveryCache.load({ providerId: "xai", account: "heavy" }, async () => [
      "grok-must-not-come-from-generic-cache",
    ]);

    await expect(
      effectiveOAuthModelOptions({ store: tokens, encKey: KEY }, config, ROUTABLE, {
        modelDiscoveryCache,
        xaiRuntimeModelOptions: () => [{ alias: "xai/grok-runtime", accounts: ["heavy"] }],
      }),
    ).resolves.toEqual([
      { alias: "anthropic/claude-from-generic-cache", accounts: ["claude-account"] },
      { alias: "xai/grok-runtime", accounts: ["heavy"] },
    ]);
  });

  it("does not let an auto-discovery cache snapshot widen a manual allowlist", async () => {
    const { tokens, config } = makeStores();
    await bind(tokens, "anthropic", "default");
    await setAccountSettings(config, KEY, "anthropic", "default", {
      modelsMode: "manual",
      enabledModels: ["claude-opus-4-6"],
    });
    const modelDiscoveryCache = createOAuthModelDiscoveryCache();
    await modelDiscoveryCache.load({ providerId: "anthropic", account: "default" }, async () => [
      "claude-fable-5",
    ]);

    await expect(
      effectiveOAuthModelOptions({ store: tokens, encKey: KEY }, config, ROUTABLE, {
        modelDiscoveryCache,
      }),
    ).resolves.toEqual([{ alias: "anthropic/claude-opus-4-6", accounts: ["default"] }]);
  });

  it("does not mutate the original Codex catalog snapshot model order", async () => {
    const { tokens, config } = makeStores();
    await bind(tokens, "openai-codex", "default", { accountId: "acc-default" });
    const baseCatalog = codexCatalog({
      default: [
        { slug: "gpt-5.6-luna", priority: 20 },
        { slug: "gpt-5.6-sol", priority: 1 },
      ],
    });
    const snapshot = baseCatalog.snapshot({
      providerId: "openai-codex",
      account: "default",
      accountIdentity: "acc-default",
      clientVersion: "0.144.1",
    });
    if (!snapshot) throw new Error("expected catalog snapshot");
    const catalog = {
      ...baseCatalog,
      snapshot: () => snapshot,
    };

    await effectiveOAuthModelOptions({ store: tokens, encKey: KEY }, config, ROUTABLE, {
      codexCatalog: catalog,
    });

    expect(snapshot.models.map((model) => model.slug)).toEqual(["gpt-5.6-luna", "gpt-5.6-sol"]);
  });

  it("groups the exposing account(s) under each alias (sorted, deduped)", async () => {
    const { tokens, config } = makeStores();
    // Two Codex accounts: both expose Sol; only `default` exposes Luna.
    await bind(tokens, "openai-codex", "default", { accountId: "acc-default" });
    await bind(tokens, "openai-codex", "mylukin", { accountId: "acc-mylukin" });
    await setAccountSettings(config, KEY, "openai-codex", "default", {
      modelsMode: "manual",
      enabledModels: ["gpt-5.6-sol", "gpt-5.6-luna"],
    });
    await setAccountSettings(config, KEY, "openai-codex", "mylukin", {
      modelsMode: "manual",
      enabledModels: ["gpt-5.6-sol"],
    });
    const options = await effectiveOAuthModelOptions(
      { store: tokens, encKey: KEY },
      config,
      ROUTABLE,
      {
        codexCatalog: codexCatalog({
          default: [{ slug: "gpt-5.6-sol" }, { slug: "gpt-5.6-luna" }],
          mylukin: [{ slug: "gpt-5.6-sol" }],
        }),
      },
    );
    expect(options).toEqual([
      { alias: "openai-codex/gpt-5.6-luna", accounts: ["default"] },
      { alias: "openai-codex/gpt-5.6-sol", accounts: ["default", "mylukin"] },
    ]);
  });

  it("keeps custom Codex ids from the manual allowlist routable", async () => {
    const { tokens, config } = makeStores();
    await bind(tokens, "openai-codex", "default", {
      accountId: "workspace-1",
      chatgptUserId: "user-1",
      chatgptPlanType: "business",
    });
    await setAccountSettings(config, KEY, "openai-codex", "default", {
      modelsMode: "manual",
      enabledModels: ["gpt-5.6-sol", "gpt-never-entitled"],
    });

    await expect(
      effectiveOAuthModelOptions({ store: tokens, encKey: KEY }, config, ROUTABLE, {
        codexCatalog: codexCatalog({
          default: [{ slug: "gpt-5.6-sol" }, { slug: "codex-auto-review", visibility: "hide" }],
        }),
      }),
    ).resolves.toEqual([
      { alias: "openai-codex/gpt-5.6-sol", accounts: ["default"] },
      { alias: "openai-codex/gpt-never-entitled", accounts: ["default"] },
    ]);
  });

  it("keeps a legacy Codex enabledModels allowlist manual when modelsMode is absent", async () => {
    const { tokens, config } = makeStores();
    await bind(tokens, "openai-codex", "default", { accountId: "workspace-1" });
    await setAccountSettings(config, KEY, "openai-codex", "default", {
      enabledModels: ["gpt-5.6-terra"],
    });

    await expect(
      effectiveOAuthModelOptions({ store: tokens, encKey: KEY }, config, ROUTABLE, {
        codexCatalog: codexCatalog({
          default: [{ slug: "gpt-5.6-sol" }, { slug: "gpt-5.6-terra" }],
        }),
      }),
    ).resolves.toEqual([{ alias: "openai-codex/gpt-5.6-terra", accounts: ["default"] }]);
  });

  // A retired slug must not come back to life through settings written before the
  // retirement — the allowlist is honoured, but the retired entry is dropped.
  it("drops retired gpt-5.5 from a legacy Codex enabledModels allowlist", async () => {
    const { tokens, config } = makeStores();
    await bind(tokens, "openai-codex", "default", { accountId: "workspace-1" });
    await setAccountSettings(config, KEY, "openai-codex", "default", {
      enabledModels: ["gpt-5.5"],
    });

    await expect(
      effectiveOAuthModelOptions({ store: tokens, encKey: KEY }, config, ROUTABLE, {
        codexCatalog: codexCatalog({
          default: [{ slug: "gpt-5.6-sol" }, { slug: "gpt-5.5" }],
        }),
      }),
    ).resolves.toEqual([]);
  });

  it("keeps hidden account models routable in auto mode while leaving display filtering to UI", async () => {
    const { tokens, config } = makeStores();
    await bind(tokens, "openai-codex", "default", { accountId: "acc-default" });

    await expect(
      effectiveOAuthModelOptions({ store: tokens, encKey: KEY }, config, ROUTABLE, {
        codexCatalog: codexCatalog({
          default: [{ slug: "gpt-5.6-sol" }, { slug: "codex-auto-review", visibility: "hide" }],
        }),
      }),
    ).resolves.toEqual([
      { alias: "openai-codex/codex-auto-review", accounts: ["default"] },
      { alias: "openai-codex/gpt-5.6", accounts: ["default"] },
      { alias: "openai-codex/gpt-5.6-sol", accounts: ["default"] },
      { alias: "openai-codex/gpt-image-2", accounts: ["default"] },
    ]);
  });

  it("returns no models when an auto-mode Codex account has no official catalog snapshot", async () => {
    const { tokens, config } = makeStores();
    await bind(tokens, "openai-codex", "default", { accountId: "acc-default" });

    await expect(
      effectiveOAuthModelOptions({ store: tokens, encKey: KEY }, config, ROUTABLE, {
        codexCatalog: codexCatalog({}),
      }),
    ).resolves.toEqual([]);
  });

  it("keeps manual Codex ids routable without a catalog snapshot", async () => {
    const { tokens, config } = makeStores();
    await bind(tokens, "openai-codex", "default", { accountId: "acc-default" });
    await setAccountSettings(config, KEY, "openai-codex", "default", {
      modelsMode: "manual",
      enabledModels: ["gpt-5.6-sol"],
    });

    await expect(
      effectiveOAuthModelOptions({ store: tokens, encKey: KEY }, config, ROUTABLE, {
        codexCatalog: codexCatalog({}),
      }),
    ).resolves.toEqual([{ alias: "openai-codex/gpt-5.6-sol", accounts: ["default"] }]);
  });
});
