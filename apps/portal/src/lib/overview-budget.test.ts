import { describe, expect, it } from "vitest";
import { budgetAttention, budgetLine } from "./overview-budget";

const unit = (limit: number, used: number) => ({
  limit,
  used,
  remaining: limit - used,
});

const budget = (over: Record<string, unknown> = {}) => ({
  requests: null,
  tokens: null,
  spend_usd: null,
  window_seconds: null,
  weekly_anchor: null,
  current_cycle: null,
  behavior: "reject" as const,
  ...over,
});

const cycle = (over: Record<string, unknown> = {}) => ({
  period_start: "2026-12-14T00:00:00.000Z",
  resets_at: "2026-12-21T00:00:00.000Z",
  requests: null,
  tokens: null,
  spend_usd: null,
  ...over,
});

describe("overview budget line", () => {
  it("has no spend state when no dollar cap is set", () => {
    expect(budgetLine(budget(), 12)).toEqual({
      spend: null,
      resetsAt: null,
      resetsEveryHours: null,
      units: [],
    });
    expect(budgetLine(null, 12).spend).toBeNull();
    expect(budgetLine(undefined, 12).units).toEqual([]);
  });

  it("shows used, cap, percent and what is left against the cycle's own count", () => {
    const line = budgetLine(
      budget({
        spend_usd: 10,
        current_cycle: cycle({ spend_usd: unit(10, 2.5) }),
      }),
      99,
    );
    expect(line.spend).toEqual({ used: 2.5, cap: 10, remaining: 7.5, pct: 25 });
    expect(line.resetsAt).toBe("2026-12-21T00:00:00.000Z");
  });

  it("falls back to the window's spend when the gateway sent no cycle", () => {
    const line = budgetLine(budget({ spend_usd: 10 }), 4);
    expect(line.spend).toEqual({ used: 4, cap: 10, remaining: 6, pct: 40 });
    expect(line.resetsAt).toBeNull();
  });

  it("caps the bar at 100% and never shows a negative remainder", () => {
    const line = budgetLine(budget({ spend_usd: 5 }), 7.5);
    expect(line.spend).toEqual({ used: 7.5, cap: 5, remaining: 0, pct: 100 });
  });

  it("names a rolling window in hours, but not a weekly one", () => {
    expect(budgetLine(budget({ spend_usd: 5, window_seconds: 18_000 }), 0).resetsEveryHours).toBe(5);
    expect(
      budgetLine(
        budget({ spend_usd: 5, window_seconds: 604_800, weekly_anchor: "2026-12-14T00:00:00Z" }),
        0,
      ).resetsEveryHours,
    ).toBeNull();
  });

  it("lists the request and token limits of the cycle even without a dollar cap", () => {
    const line = budgetLine(
      budget({
        requests: 100,
        tokens: 5000,
        current_cycle: cycle({ requests: unit(100, 30), tokens: unit(5000, 6000) }),
      }),
      0,
    );
    expect(line.spend).toBeNull();
    expect(line.units).toEqual([
      { kind: "requests", used: 30, remaining: 70, limit: 100 },
      { kind: "tokens", used: 6000, remaining: -1000, limit: 5000 },
    ]);
  });
});

describe("budget attention", () => {
  it("is nothing without a cap or while far from it", () => {
    expect(budgetAttention(budgetLine(budget(), 5))).toBeNull();
    expect(budgetAttention(budgetLine(budget({ spend_usd: 100 }), 79))).toBeNull();
  });

  it("warns from 80% of the spend cap and says when it is used up", () => {
    expect(budgetAttention(budgetLine(budget({ spend_usd: 100 }), 80))).toEqual({
      kind: "spend",
      pct: 80,
      full: false,
    });
    expect(budgetAttention(budgetLine(budget({ spend_usd: 100 }), 130))).toEqual({
      kind: "spend",
      pct: 100,
      full: true,
    });
  });

  it("looks at request and token limits too and reports the fullest one", () => {
    const line = budgetLine(
      budget({
        current_cycle: cycle({ requests: unit(100, 85), tokens: unit(1000, 950) }),
      }),
      0,
    );
    expect(budgetAttention(line)).toEqual({ kind: "tokens", pct: 95, full: false });
  });
});
