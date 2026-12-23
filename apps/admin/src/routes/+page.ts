import { listRequests, type RequestListItem } from '$lib/api/requests.js';
import { type DashboardStats, EMPTY_STATS, getStats } from '$lib/api/stats.js';
import {
  pctDelta,
  resolveStatsWindow,
  resolveTodayComparisonWindow,
  resolveYesterdayComparisonWindow,
  trendBucketForRange,
} from '$lib/dashboard-chart.js';
import {
  bucketForWindow,
  clientTzOffsetMinutes,
  isValidDateParam,
  parseRange,
  resolveCustomDayWindow,
  resolveWindow,
} from '$lib/requests-filters.js';
import { loadOverviewSources, type OverviewSources } from '$lib/overview-sources.js';
import type { PageLoad } from './$types.js';

// Dashboard load (SPA, client-side): read the date-range preset from the URL
// (?range=…, default 24h — a live dashboard cares about recent traffic), resolve
// it to an absolute window in client-local time (the gateway stays
// timezone-agnostic), and pull TWO things for that window:
//   1. the token-accounting aggregate (getStats) — a real SQL SUM/GROUP BY over
//      the whole window, NOT a client-side reduce of a sample. This feeds the
//      headline cards + the trend / by-model charts.
//   2. a small recent-requests page (listRequests) — still needed for the table
//      preview; only its first 10 rows are shown, so a modest page is plenty.
// Both fail SOFT independently — a fresh gateway with no telemetry (or an admin
// API hiccup) shows a zeroed dashboard rather than an error page. Re-runs on every
// navigation (range change / back-button) since it depends on `url`.

export const load: PageLoad = ({ url }) => _loadOverview(url);

// A timer refresh has a usable snapshot. Keep each successful section if the
// corresponding read fails, while a first visit still uses the empty defaults.
export async function _loadOverview(
  url: URL,
  previous?: { agg: DashboardStats; items: RequestListItem[] },
) {
  const range = parseRange(url.searchParams.get('range'), 'today');
  const startRaw = url.searchParams.get('start')?.trim();
  const endRaw = url.searchParams.get('end')?.trim();
  const startDate = isValidDateParam(startRaw) ? startRaw : undefined;
  const endDate = isValidDateParam(endRaw) ? endRaw : undefined;
  const now = Date.now();

  // A valid custom calendar-day range (start/end) OVERRIDES the preset; a
  // half-filled or inverted range falls back to it. Custom mode buckets by the
  // resolved span (hour for ≤2 days, else day) and has no day-over-day comparison.
  const custom = startDate && endDate ? resolveCustomDayWindow(startDate, endDate) : null;
  const { start, end } = custom ?? resolveWindow(range, now);
  const statsWindow = custom ?? resolveStatsWindow(range, now);
  const bucket = custom ? bucketForWindow(custom.start, custom.end) : trendBucketForRange(range);
  // Send the viewer's UTC offset so the SQL series buckets break at local midnight
  // (not 00:00 UTC) — the fix for the "8am boundary" on UTC+8 dashboards.
  const tzOffsetMinutes = clientTzOffsetMinutes();

  // These reads are independent. Start them together so navigation latency is the
  // slowest read, not the sum of three reads. Each promise owns its fail-soft value
  // so one admin-API hiccup still cannot sink the rest of the dashboard.
  const aggPromise = (async (): Promise<DashboardStats> => {
    try {
      return await getStats({ ...statsWindow, bucket, tzOffsetMinutes });
    } catch {
      return previous?.agg ?? EMPTY_STATS;
    }
  })();
  const itemsPromise = (async (): Promise<RequestListItem[]> => {
    try {
      return (await listRequests({ start, end, pageSize: 10 })).items;
    } catch {
      return previous?.items ?? [];
    }
  })();
  const comparisonTotalsPromise =
    !custom && (range === 'today' || range === 'yesterday')
      ? (async (): Promise<DashboardStats['totals'] | null> => {
          try {
            const cmp =
              range === 'today'
                ? resolveTodayComparisonWindow(now)
                : resolveYesterdayComparisonWindow(now);
            return (await getStats({ ...cmp, bucket, tzOffsetMinutes })).totals;
          } catch {
            return null;
          }
        })()
      : Promise.resolve(null);

  const [agg, items, comparisonTotals] = await Promise.all([
    aggPromise,
    itemsPromise,
    comparisonTotalsPromise,
  ]);

  // The attention strip and the new-instance checklist read provider accounts, keys and
  // (for an empty window) the all-time request count. They are NOT awaited: the page
  // renders at once and those two blocks fill in when their reads land (each source
  // fails soft on its own, so this promise never rejects).
  const sources: Promise<OverviewSources> = loadOverviewSources({
    requestsInWindow: agg.totals.requests,
  });

  // Derive the headline card numbers from the SQL aggregate (the real totals over
  // the whole window, not a sample). Token totals: Input = prompt, Output =
  // completion, Total = the two summed, Cached = cached prompt tokens.
  const t = agg.totals;
  const successRate = t.requests === 0 ? null : Math.round((t.okCount / t.requests) * 100);
  // Cache hit rate: the share of input (prompt) tokens served from cache. Cached
  // tokens are a subset of prompt tokens, so this is cached ÷ prompt; null when the
  // window has no input tokens (→ the card hides the line rather than dividing by 0).
  const cacheHitRate =
    t.promptTokens === 0 ? null : Math.round((t.cachedTokens / t.promptTokens) * 100);

  // Prior-day deltas — shown on the TODAY and YESTERDAY views, each baselined
  // against the WHOLE prior calendar day. TODAY: today-so-far vs yesterday's full
  // day (a pace read). YESTERDAY: yesterday's full day vs the day before — a
  // complete-day-vs-complete-day read, which is the MORE meaningful comparison
  // (today isn't over yet, so today-vs-yesterday under-reads mid-day). Each entry
  // carries {pct, base}: base is the baseline value, surfaced in the card tooltip
  // so the comparison is transparent. Suppressed entirely when the baseline had too
  // little traffic. Fail-soft: a hiccup → no deltas, cards just omit them.
  const MIN_COMPARISON_BASELINE_REQUESTS = 10;
  let compare: Record<string, { pct: number | null; base: number }> | null = null;
  if (comparisonTotals && comparisonTotals.requests >= MIN_COMPARISON_BASELINE_REQUESTS) {
    const y = comparisonTotals;
    const yTotalTokens = y.promptTokens + y.completionTokens;
    compare = {
      requests: { pct: pctDelta(t.requests, y.requests), base: y.requests },
      totalTokens: {
        pct: pctDelta(t.promptTokens + t.completionTokens, yTotalTokens),
        base: yTotalTokens,
      },
      inputTokens: { pct: pctDelta(t.promptTokens, y.promptTokens), base: y.promptTokens },
      outputTokens: {
        pct: pctDelta(t.completionTokens, y.completionTokens),
        base: y.completionTokens,
      },
      cachedTokens: { pct: pctDelta(t.cachedTokens, y.cachedTokens), base: y.cachedTokens },
      totalCost: {
        pct: pctDelta(t.totalCostUsd ?? 0, y.totalCostUsd ?? 0),
        base: y.totalCostUsd ?? 0,
      },
    };
  }

  return {
    range,
    // Echo the custom window only when it is the ACTIVE one (valid + ordered), so
    // the From/To inputs mirror the real state and a preset view shows them empty.
    startDate: custom ? startDate : undefined,
    endDate: custom ? endDate : undefined,
    bucket,
    agg,
    items,
    sources,
    compare,
    stats: {
      total: t.requests,
      ok: t.okCount,
      errors: t.errorCount,
      successRate,
      avgLatency: t.avgLatencyMs === null ? null : Math.round(t.avgLatencyMs),
      // True throughput across the window (aggregate Σoutput ÷ Σgeneration time, SQL-
      // computed); null = no streamed row had a measured window → the card shows '—'.
      avgTps: t.avgTps,
      totalCost: t.totalCostUsd,
      totalTokens: t.promptTokens + t.completionTokens,
      inputTokens: t.promptTokens,
      outputTokens: t.completionTokens,
      cachedTokens: t.cachedTokens,
      cacheHitRate,
    },
  };
}
