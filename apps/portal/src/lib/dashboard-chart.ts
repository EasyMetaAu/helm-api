// Overview window and delta helpers. The trend-chart axis helpers live in @helm/ui (the chart
// draws with them) and are re-exported here for the pages.
export { formatTrendTick, trendAxisTicks } from "@helm/ui/lib/chart-axis";
export type { TrendBucket, TrendPointLike } from "@helm/ui/lib/chart-axis";

export function resolveTodayWindow(nowMs: number): {
  start: number;
  end: number;
} {
  const start = new Date(nowMs);
  start.setHours(0, 0, 0, 0);
  return { start: start.getTime(), end: nowMs };
}

export function resolveYesterdayWindow(nowMs: number): {
  start: number;
  end: number;
} {
  const today = new Date(nowMs);
  today.setHours(0, 0, 0, 0);
  const end = today.getTime();
  today.setDate(today.getDate() - 1);
  return { start: today.getTime(), end };
}

export function pctDelta(current: number, baseline: number): number | null {
  if (!(baseline > 0)) return null;
  return Math.round(((current - baseline) / baseline) * 100);
}

// Share % for the Overview "by model" table: each model's slice of the total
// tokens across the whole `by_model` list (the SAME denominator the donut chart
// slices by), rounded to a whole percent. Pure/testable — the page only maps the
// result onto table rows. Empty input or an all-zero total → every row gets 0
// (never NaN/Infinity from a 0/0 division).
export function tokenSharePct(totalTokens: number, allTokens: number): number {
  if (allTokens <= 0) return 0;
  return Math.round((totalTokens / allTokens) * 100);
}
