import type { ApiKeyRecord, RoutingSignal } from "@helm/shared";
import { afterEach, describe, expect, it } from "vitest";
import { type Adapters, drivers } from "./test/drivers.js";

function signal(over: Partial<RoutingSignal> = {}): RoutingSignal {
  return {
    taskType: "chat",
    lane: "balanced",
    windowStart: 1_000,
    windowEnd: 2_000,
    samples: 3,
    successRate: 0.66,
    fallbackRate: 0.1,
    classifierFallbackRate: 0.2,
    errorRate: 0.34,
    p50LatencyMs: 120,
    p95LatencyMs: 300,
    avgCostUsd: 0.0021,
    updatedAt: 5_000,
    ...over,
  };
}

describe.each(drivers)("Store port contract — $name", ({ make }) => {
  let ctx: { stores: Adapters; close: () => Promise<void> };
  afterEach(async () => {
    await ctx?.close();
  });

  // --- KeyStore -----------------------------------------------------------
  describe("KeyStore", () => {
    it("round-trips create -> getByHash with native boolean/array restored", async () => {
      ctx = await make();
      await ctx.stores.keys.createKey({
        keyId: "k1",
        hash: "sha256_h1",
        prefix: "helm_live_ab12",
        accountId: "acct",
        role: "user",
        allowedLanes: ["economy", "balanced"],
        allowCustomModel: true,
        allowFastMode: true,
        requestContentMode: "payload",
      });
      const got = await ctx.stores.keys.getByHash("sha256_h1");
      expect(got).toMatchObject<Partial<ApiKeyRecord>>({
        key_id: "k1",
        hash: "sha256_h1",
        prefix: "helm_live_ab12",
        account_id: "acct",
        role: "user",
        allowed_lanes: ["economy", "balanced"],
        allow_custom_model: true,
        allow_fast_mode: true,
        request_content_mode: "payload",
        disabled: false,
      });
    });

    it("never persists a plaintext key (only hash + prefix)", async () => {
      ctx = await make();
      await ctx.stores.keys.createKey({
        keyId: "k1",
        hash: "sha256_of_plaintext",
        prefix: "helm_live_ab12",
        accountId: "acct",
        role: "root",
      });
      const got = await ctx.stores.keys.getByHash("sha256_of_plaintext");
      expect(got && "plaintext" in got).toBe(false);
      expect(got?.hash).toBe("sha256_of_plaintext");
    });

    it("disable is a soft flag: key still retrievable, only disabled changes", async () => {
      ctx = await make();
      await ctx.stores.keys.createKey({
        keyId: "k1",
        hash: "h1",
        prefix: "helm_live_a",
        accountId: "acct",
        role: "user",
        allowedLanes: ["economy", "balanced"],
      });
      await ctx.stores.keys.disable("k1");
      const got = await ctx.stores.keys.getByHash("h1");
      expect(got?.disabled).toBe(true);
      expect(got?.allowed_lanes).toEqual(["economy", "balanced"]);
    });

    it("disable on a missing key rejects (not silently)", async () => {
      ctx = await make();
      await expect(ctx.stores.keys.disable("nope")).rejects.toThrow();
    });

    it("list returns [] when empty and all records when populated", async () => {
      ctx = await make();
      expect(await ctx.stores.keys.list()).toEqual([]);
      await ctx.stores.keys.createKey({
        keyId: "k1",
        hash: "h1",
        prefix: "p1",
        accountId: "a",
        role: "root",
      });
      await ctx.stores.keys.createKey({
        keyId: "k2",
        hash: "h2",
        prefix: "p2",
        accountId: "a",
        role: "user",
      });
      expect(await ctx.stores.keys.list()).toHaveLength(2);
    });

    it("getByHash returns null on a miss (no throw)", async () => {
      ctx = await make();
      expect(await ctx.stores.keys.getByHash("unknown")).toBeNull();
    });

    it("rejects a duplicate hash (unique constraint)", async () => {
      ctx = await make();
      await ctx.stores.keys.createKey({
        keyId: "k1",
        hash: "same",
        prefix: "p1",
        accountId: "a",
        role: "root",
      });
      await expect(
        ctx.stores.keys.createKey({
          keyId: "k2",
          hash: "same",
          prefix: "p2",
          accountId: "a",
          role: "user",
        }),
      ).rejects.toThrow();
    });

    it("stores optional encrypted recovery material and rotates secret identity in-place", async () => {
      ctx = await make();
      await ctx.stores.keys.createKey({
        keyId: "k1",
        hash: "h1",
        prefix: "helm_live_old",
        secretEnc: "enc:old",
        accountId: "a",
        role: "user",
        name: "Production",
        allowedLanes: ["balanced"],
        rateLimitRpm: 7,
      });
      expect(await ctx.stores.keys.getSecretEnc("k1")).toBe("enc:old");

      await ctx.stores.keys.rotateKey("k1", {
        hash: "h2",
        prefix: "helm_live_new",
        secretEnc: "enc:new",
      });

      expect(await ctx.stores.keys.getByHash("h1")).toBeNull();
      const got = await ctx.stores.keys.getByHash("h2");
      expect(got).toMatchObject<Partial<ApiKeyRecord>>({
        key_id: "k1",
        prefix: "helm_live_new",
        name: "Production",
        allowed_lanes: ["balanced"],
        rate_limit_rpm: 7,
      });
      expect(await ctx.stores.keys.getSecretEnc("k1")).toBe("enc:new");
    });

    it("per-key rate limits: omitted -> null, set at create round-trips, updateKey edits", async () => {
      ctx = await make();
      // omitted -> null (inherit system default)
      await ctx.stores.keys.createKey({
        keyId: "k1",
        hash: "h1",
        prefix: "p1",
        accountId: "a",
        role: "user",
      });
      let got = await ctx.stores.keys.getByHash("h1");
      expect(got?.rate_limit_rpm).toBeNull();
      expect(got?.rate_limit_tpm).toBeNull();
      // set at create (0 = explicit unlimited for that dimension)
      await ctx.stores.keys.createKey({
        keyId: "k2",
        hash: "h2",
        prefix: "p2",
        accountId: "a",
        role: "user",
        rateLimitRpm: 60,
        rateLimitTpm: 0,
      });
      got = await ctx.stores.keys.getByHash("h2");
      expect(got?.rate_limit_rpm).toBe(60);
      expect(got?.rate_limit_tpm).toBe(0);
      // edit + clear back to inherit
      await ctx.stores.keys.updateKey("k1", { rateLimitRpm: 100, rateLimitTpm: 5000 });
      got = await ctx.stores.keys.getByHash("h1");
      expect(got?.rate_limit_rpm).toBe(100);
      expect(got?.rate_limit_tpm).toBe(5000);
      // PARTIAL: patching only rpm leaves tpm untouched (no concurrent-clobber).
      await ctx.stores.keys.updateKey("k1", { rateLimitRpm: 7 });
      got = await ctx.stores.keys.getByHash("h1");
      expect(got?.rate_limit_rpm).toBe(7);
      expect(got?.rate_limit_tpm).toBe(5000);
      await ctx.stores.keys.updateKey("k1", { rateLimitRpm: null, rateLimitTpm: null });
      got = await ctx.stores.keys.getByHash("h1");
      expect(got?.rate_limit_rpm).toBeNull();
      expect(got?.rate_limit_tpm).toBeNull();
    });

    it("concurrency_limit: omitted -> null (unlimited), set at create round-trips, updateKey edits + clears", async () => {
      ctx = await make();
      // omitted -> null (unlimited)
      await ctx.stores.keys.createKey({
        keyId: "k1",
        hash: "h1",
        prefix: "p1",
        accountId: "a",
        role: "user",
      });
      let got = await ctx.stores.keys.getByHash("h1");
      expect(got?.concurrency_limit).toBeNull();
      // set at create
      await ctx.stores.keys.createKey({
        keyId: "k2",
        hash: "h2",
        prefix: "p2",
        accountId: "a",
        role: "user",
        concurrencyLimit: 4,
      });
      got = await ctx.stores.keys.getByHash("h2");
      expect(got?.concurrency_limit).toBe(4);
      // edit, then clear back to unlimited; sibling caps untouched (no clobber)
      await ctx.stores.keys.updateKey("k1", { concurrencyLimit: 2, rateLimitRpm: 9 });
      got = await ctx.stores.keys.getByHash("h1");
      expect(got?.concurrency_limit).toBe(2);
      expect(got?.rate_limit_rpm).toBe(9);
      await ctx.stores.keys.updateKey("k1", { concurrencyLimit: null });
      got = await ctx.stores.keys.getByHash("h1");
      expect(got?.concurrency_limit).toBeNull();
      expect(got?.rate_limit_rpm).toBe(9);
    });

    it("request-content mode: omitted inherits, updateKey overrides and clears", async () => {
      ctx = await make();
      await ctx.stores.keys.createKey({
        keyId: "k1",
        hash: "h1",
        prefix: "p1",
        accountId: "a",
        role: "user",
      });
      expect((await ctx.stores.keys.getByHash("h1"))?.request_content_mode).toBeNull();

      await ctx.stores.keys.updateKey("k1", { requestContentMode: "session" });
      expect((await ctx.stores.keys.getByHash("h1"))?.request_content_mode).toBe("session");

      await ctx.stores.keys.updateKey("k1", { requestContentMode: null });
      expect((await ctx.stores.keys.getByHash("h1"))?.request_content_mode).toBeNull();
    });

    it("memory defaults: omitted -> off/null/auto, set at create round-trips, updateKey edits + clears", async () => {
      ctx = await make();
      // omitted -> a new key is fail-safe by default (memory off) while keeping
      // thread_source auto so an explicitly memory-enabled key can derive a thread.
      await ctx.stores.keys.createKey({
        keyId: "k1",
        hash: "h1",
        prefix: "p1",
        accountId: "a",
        role: "user",
      });
      let got = await ctx.stores.keys.getByHash("h1");
      expect(got?.memory_mode).toBe("off");
      expect(got?.memory_project_id).toBeNull();
      expect(got?.memory_thread_source).toBe("auto");
      // set at create
      await ctx.stores.keys.createKey({
        keyId: "k2",
        hash: "h2",
        prefix: "p2",
        accountId: "a",
        role: "user",
        memoryMode: "inject",
        memoryProjectId: "proj-1",
        memoryThreadSource: "auto",
      });
      got = await ctx.stores.keys.getByHash("h2");
      expect(got?.memory_mode).toBe("inject");
      expect(got?.memory_project_id).toBe("proj-1");
      expect(got?.memory_thread_source).toBe("auto");
      // edit; sibling caps untouched (no clobber)
      await ctx.stores.keys.updateKey("k1", { memoryMode: "observe", rateLimitRpm: 9 });
      got = await ctx.stores.keys.getByHash("h1");
      expect(got?.memory_mode).toBe("observe");
      expect(got?.rate_limit_rpm).toBe(9);
      // clear the project id back to null; mode/source keep their values
      await ctx.stores.keys.updateKey("k2", { memoryProjectId: null });
      got = await ctx.stores.keys.getByHash("h2");
      expect(got?.memory_project_id).toBeNull();
      expect(got?.memory_mode).toBe("inject");
      expect(got?.memory_thread_source).toBe("auto");
    });

    it("updateKey edits caps (allowed_lanes / allow_custom_model / allow_fast_mode) and clears with null", async () => {
      ctx = await make();
      await ctx.stores.keys.createKey({
        keyId: "k1",
        hash: "h1",
        prefix: "p1",
        accountId: "a",
        role: "user",
      });
      await ctx.stores.keys.updateKey("k1", {
        allowedLanes: ["economy", "balanced"],
        allowCustomModel: true,
        blockedModels: ["gpt-4o"],
        allowFastMode: true,
      });
      let got = await ctx.stores.keys.getByHash("h1");
      expect(got?.allowed_lanes).toEqual(["economy", "balanced"]);
      expect(got?.allow_custom_model).toBe(true);
      expect(got?.blocked_models).toEqual(["gpt-4o"]);
      expect(got?.allow_fast_mode).toBe(true);
      expect(got?.role).toBe("user"); // never rewritten by updateKey
      // null clears the whitelist back to "no cap"; an omitted field is left untouched.
      await ctx.stores.keys.updateKey("k1", { allowedLanes: null, blockedModels: null });
      got = await ctx.stores.keys.getByHash("h1");
      expect(got?.allowed_lanes).toBeNull();
      expect(got?.allow_custom_model).toBe(true);
      expect(got?.blocked_models).toBeNull();
      expect(got?.allow_fast_mode).toBe(true);
    });

    it("updateKey on a missing key rejects (not silently)", async () => {
      ctx = await make();
      await expect(
        ctx.stores.keys.updateKey("nope", { rateLimitRpm: 1, rateLimitTpm: 1 }),
      ).rejects.toThrow();
    });
  });

  // --- RateLimitStore -----------------------------------------------------
  describe("RateLimitStore", () => {
    it("consume decrements and rejects when empty", async () => {
      ctx = await make();
      const a = await ctx.stores.rateLimit.consume("k1", "rpm", null, 2, 1, 0);
      expect(a.ok).toBe(true);
      expect(a.remaining).toBe(1);
      const b = await ctx.stores.rateLimit.consume("k1", "rpm", a.state, 2, 1, 0);
      expect(b.ok).toBe(true);
      expect(b.remaining).toBe(0);
      const c = await ctx.stores.rateLimit.consume("k1", "rpm", b.state, 2, 1, 0);
      expect(c.ok).toBe(false);
    });

    it("persists bucket state across fresh store instances (simulated restart)", async () => {
      ctx = await make();
      await ctx.stores.rateLimit.consume("k1", "rpm", null, 2, 1, 0);
      await ctx.stores.rateLimit.consume("k1", "rpm", null, 2, 1, 0);
      // A new call with no state hint must read the persisted (now-empty) bucket.
      const third = await ctx.stores.rateLimit.consume("k1", "rpm", null, 2, 1, 0);
      expect(third.ok).toBe(false);
    });

    it("N parallel consumes on a fresh capacity=1 bucket grant exactly one", async () => {
      ctx = await make();
      // Cold bucket (no row yet): concurrent transactions must serialize so the
      // first sighting cannot be seeded twice and over-spent. capacity=1, cost=1
      // => exactly one of N parallel consume()s may succeed.
      const N = 8;
      const results = await Promise.all(
        Array.from({ length: N }, () => ctx.stores.rateLimit.consume("hot", "rpm", null, 1, 1, 0)),
      );
      expect(results.filter((r) => r.ok)).toHaveLength(1);
    });
  });

  // --- SignalStore --------------------------------------------------------
  describe("SignalStore", () => {
    it("upsert then getSignal round-trips the full shape", async () => {
      ctx = await make();
      const sig = signal();
      await ctx.stores.signals.upsertSignals([sig]);
      expect(await ctx.stores.signals.getSignal("chat", "balanced")).toEqual(sig);
    });

    it("getSignal returns null for an unknown (taskType, lane)", async () => {
      ctx = await make();
      expect(await ctx.stores.signals.getSignal("nope", "nope")).toBeNull();
    });

    it("upsert overwrites the existing (taskType, lane) — never duplicates", async () => {
      ctx = await make();
      await ctx.stores.signals.upsertSignals([signal({ samples: 3, updatedAt: 1 })]);
      await ctx.stores.signals.upsertSignals([signal({ samples: 9, updatedAt: 2 })]);
      const got = await ctx.stores.signals.getSignal("chat", "balanced");
      expect(got?.samples).toBe(9);
      expect(got?.updatedAt).toBe(2);
    });

    it("preserves a null avgCostUsd through the round-trip", async () => {
      ctx = await make();
      await ctx.stores.signals.upsertSignals([signal({ avgCostUsd: null })]);
      expect((await ctx.stores.signals.getSignal("chat", "balanced"))?.avgCostUsd).toBeNull();
    });
  });

  // --- ConfigStore --------------------------------------------------------
  describe("ConfigStore", () => {
    it("get returns null on a miss, set then get round-trips, set upserts", async () => {
      ctx = await make();
      expect(await ctx.stores.config.get("k")).toBeNull();
      await ctx.stores.config.set("k", "v1");
      expect(await ctx.stores.config.get("k")).toBe("v1");
      await ctx.stores.config.set("k", "v2");
      expect(await ctx.stores.config.get("k")).toBe("v2");
    });

    it("atomically sets a numeric guard only when missing or old enough", async () => {
      ctx = await make();
      if (!ctx.stores.config.setIfMissingOrNumericLte) {
        throw new Error("ConfigStore must support atomic numeric reservations");
      }
      const setIf = ctx.stores.config.setIfMissingOrNumericLte.bind(ctx.stores.config);

      await expect(setIf("guard", "100", 50)).resolves.toBe(true);
      expect(await ctx.stores.config.get("guard")).toBe("100");
      await expect(setIf("guard", "200", 99)).resolves.toBe(false);
      expect(await ctx.stores.config.get("guard")).toBe("100");
      await expect(setIf("guard", "200", 100)).resolves.toBe(true);
      expect(await ctx.stores.config.get("guard")).toBe("200");

      await ctx.stores.config.set("guard", "not-a-number");
      await expect(setIf("guard", "300", 1_000)).resolves.toBe(false);
      expect(await ctx.stores.config.get("guard")).toBe("not-a-number");
    });
  });
});
