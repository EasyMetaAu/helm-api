import type { DecisionRecord } from "@helm/shared";
import { describe, expect, it } from "vitest";
import {
  markServingAccount,
  servedByAccount,
  stampServingAccount,
  withServingAccountCapture,
} from "./serving-account.js";

const ACCT = { providerId: "anthropic", account: "default" };

describe("withServingAccountCapture + markServingAccount (ALS bridge)", () => {
  it("captures the account marked by onSelect inside the run scope", async () => {
    const { result, servingAccount } = await withServingAccountCapture(async () => {
      // Simulates the pool's onSelect firing deep inside routeRequest/execute.
      markServingAccount("anthropic", "default");
      return "ok";
    });
    expect(result).toBe("ok");
    expect(servingAccount).toEqual({ providerId: "anthropic", account: "default" });
  });

  it("carries an account selection snapshot into the request holder", async () => {
    const selection = {
      strategy: "balanced" as const,
      reason: "lru" as const,
      captured_at_ms: 1,
      omitted_candidates: 0,
      candidates: [],
    };
    const result = await withServingAccountCapture(async () =>
      markServingAccount("anthropic", "default", undefined, selection),
    );
    expect(result.servingAccount?.selection).toEqual(selection);
  });

  it("captures null when nothing marks an account (configured / non-OAuth provider)", async () => {
    const { result, servingAccount } = await withServingAccountCapture(async () => 42);
    expect(result).toBe(42);
    expect(servingAccount).toBeNull();
  });

  it("markServingAccount outside a run scope is a no-op (never throws)", () => {
    // No active ALS store (e.g. a unit test / non-OAuth path) — fail-open.
    expect(() => markServingAccount("anthropic", "default")).not.toThrow();
  });
});

describe("servedByAccount", () => {
  it("attributes only when the served alias belongs to the marked account's provider", () => {
    // The synthesized OAuth pool serves `<providerId>/<model>` aliases.
    expect(servedByAccount(ACCT, "anthropic/claude-opus-4")).toBe(true);
  });

  it("drops a STALE account after fallback to a different provider", () => {
    // OAuth attempt marked anthropic, but a configured/non-OAuth provider served.
    expect(servedByAccount(ACCT, "zenmux/auto")).toBe(false);
    // Or a DIFFERENT OAuth provider served (cross-provider fallback).
    expect(servedByAccount(ACCT, "openai-codex/gpt-5.5")).toBe(false);
  });

  it("does not attribute on an errored / unknown final (null alias) or no account", () => {
    expect(servedByAccount(ACCT, null)).toBe(false);
    expect(servedByAccount(null, "anthropic/claude-opus-4")).toBe(false);
  });

  it("requires the slash boundary (no prefix-substring false positives)", () => {
    expect(servedByAccount(ACCT, "anthropic-mirror/x")).toBe(false);
  });
});

describe("stampServingAccount", () => {
  function decision(
    modelAlias: string | null = "anthropic/claude-opus-4-8",
    attempts: Array<{ alias: string; skipped: boolean }> = [],
  ): DecisionRecord {
    return {
      final: { model_alias: modelAlias },
      provider_attempts: attempts,
      serving_account: null,
    } as unknown as DecisionRecord;
  }

  it("stamps the final subscription account only when the served alias belongs to it", () => {
    const d = decision();
    stampServingAccount(d, ACCT);
    expect(d.serving_account).toEqual({ provider_id: "anthropic", account: "default" });
  });

  it("clears stale selections after fallback to another provider", () => {
    const d = decision("openai/gpt-5");
    stampServingAccount(d, ACCT);
    expect(d.serving_account).toBeNull();
  });

  it("stamps the final attempted subscription account when every provider fails", () => {
    const d = decision(null, [{ alias: "anthropic/claude-opus-4-8", skipped: false }]);
    stampServingAccount(d, ACCT);
    expect(d.serving_account).toEqual({ provider_id: "anthropic", account: "default" });
  });

  it("does not stamp an account when a later provider was attempted or every candidate skipped", () => {
    const laterProvider = decision(null, [
      { alias: "anthropic/claude-opus-4-8", skipped: false },
      { alias: "openai/gpt-5", skipped: false },
    ]);
    stampServingAccount(laterProvider, ACCT);
    expect(laterProvider.serving_account).toBeNull();

    const skipped = decision(null, [{ alias: "anthropic/claude-opus-4-8", skipped: true }]);
    stampServingAccount(skipped, ACCT);
    expect(skipped.serving_account).toBeNull();
  });
});

// Prod 2026-12-10: 211 Codex requests failed with all_providers_failed and the decision
// record named NO account — serving_account is null on failure and the holder kept only
// the last selection. The account trail is what tells the operator which subscription
// account(s) the request was actually sent to.
describe("account trail (which subscription accounts a request was sent to)", () => {
  function decision(
    modelAlias: string | null,
    attempts: Array<{ alias: string; skipped: boolean }> = [],
  ): DecisionRecord {
    return {
      final: { model_alias: modelAlias },
      provider_attempts: attempts,
      serving_account: null,
    } as unknown as DecisionRecord;
  }

  it("remembers accounts selected before the current one (in-pool rotation)", async () => {
    const { servingAccount } = await withServingAccountCapture(async () => {
      markServingAccount("openai-codex", "a");
      markServingAccount("openai-codex", "b");
    });
    expect(servingAccount?.account).toBe("b");
    expect(servingAccount?.previous).toEqual([{ providerId: "openai-codex", account: "a" }]);
  });

  it("records the account a request failed on even when the whole chain failed", async () => {
    const { servingAccount } = await withServingAccountCapture(async () => {
      markServingAccount("openai-codex", "a");
    });
    const d = decision(null, [
      { alias: "openai-codex/gpt-6.2-astra", skipped: false },
      { alias: "openai/gpt-6.2-astra", skipped: false },
    ]);
    stampServingAccount(d, servingAccount);
    expect(d.serving_account).toBeNull();
    expect(d.account_trail).toEqual([{ provider_id: "openai-codex", account: "a" }]);
  });

  it("records failed accounts in order before the account that finally served", async () => {
    const { servingAccount } = await withServingAccountCapture(async () => {
      markServingAccount("openai-codex", "a");
      markServingAccount("openai-codex", "b");
    });
    const d = decision("openai-codex/gpt-6.2-astra");
    stampServingAccount(d, servingAccount);
    expect(d.serving_account).toEqual({ provider_id: "openai-codex", account: "b" });
    expect(d.account_trail).toEqual([
      { provider_id: "openai-codex", account: "a" },
      { provider_id: "openai-codex", account: "b" },
    ]);
  });

  it("adds no trail when the first selected account served the request", () => {
    const d = decision("anthropic/claude-opus-4-8");
    stampServingAccount(d, ACCT);
    expect(d.account_trail).toBeUndefined();
  });
});
