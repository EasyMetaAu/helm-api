// What the portal Overview's one-line budget shows, derived from the key's budget and the
// spend of the window on screen. Pure: the page formats the numbers.
import type { UsageStats } from "./api/portal";

type Budget = UsageStats["budget"];

export interface BudgetLine {
  /** The dollar cap with what is used and left; null = no spend limit. */
  spend: { used: number; cap: number; remaining: number; pct: number } | null;
  /** When the current cycle resets (the gateway's own timestamp); null without a cycle. */
  resetsAt: string | null;
  /** Hours of a rolling window; null for a weekly cycle or no window. */
  resetsEveryHours: number | null;
  /** Request and token limits of the cycle that have a cap. `remaining` can be negative. */
  units: Array<{
    kind: "requests" | "tokens";
    used: number;
    remaining: number;
    limit: number;
  }>;
}

export function budgetLine(
  budget: Budget | null | undefined,
  windowSpendUsd: number,
): BudgetLine {
  const cycle = budget?.current_cycle ?? null;
  const cap = budget?.spend_usd ?? null;
  // The cycle's own count when the gateway sent one; otherwise the selected window's spend.
  const used = cycle?.spend_usd?.used ?? windowSpendUsd;
  const units: BudgetLine["units"] = [];
  if (cycle?.requests) units.push({ kind: "requests", ...pick(cycle.requests) });
  if (cycle?.tokens) units.push({ kind: "tokens", ...pick(cycle.tokens) });
  return {
    spend:
      cap === null
        ? null
        : {
            used,
            cap,
            remaining: Math.max(0, cap - used),
            pct: cap > 0 ? Math.min(100, (used / cap) * 100) : 0,
          },
    resetsAt: cycle?.resets_at ?? null,
    resetsEveryHours:
      budget?.window_seconds && budget.weekly_anchor == null
        ? Math.round(budget.window_seconds / 3600)
        : null,
    units,
  };
}

function pick(unit: { used: number; remaining: number; limit: number }) {
  return { used: unit.used, remaining: unit.remaining, limit: unit.limit };
}

export interface BudgetAttention {
  /** Which limit is the fullest. */
  kind: "spend" | "requests" | "tokens";
  /** Percent of that limit used, whole number, capped at 100. */
  pct: number;
  /** True once the limit is fully used. */
  full: boolean;
}

/** The "close to your limit" warning: the fullest limit once it passes 80%; else null. */
export function budgetAttention(
  line: BudgetLine,
  threshold = 80,
): BudgetAttention | null {
  const candidates: Array<{ kind: BudgetAttention["kind"]; ratio: number }> = [];
  if (line.spend && line.spend.cap > 0) {
    candidates.push({ kind: "spend", ratio: line.spend.used / line.spend.cap });
  }
  for (const unit of line.units) {
    if (unit.limit > 0) {
      candidates.push({ kind: unit.kind, ratio: unit.used / unit.limit });
    }
  }
  const fullest = candidates.sort((a, b) => b.ratio - a.ratio)[0];
  if (!fullest || fullest.ratio * 100 < threshold) return null;
  const pct = Math.min(100, Math.floor(fullest.ratio * 100));
  return { kind: fullest.kind, pct, full: fullest.ratio >= 1 };
}
