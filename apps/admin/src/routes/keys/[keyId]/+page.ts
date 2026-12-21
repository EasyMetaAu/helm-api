import { error } from '@sveltejs/kit';
import { getKey, getKeysUsage, type KeyUsage } from '$lib/api/keys.js';
import { listLanes } from '$lib/api/lanes.js';
import { getSettings } from '$lib/api/settings.js';
import { type DashboardStats, EMPTY_STATS, getStats } from '$lib/api/stats.js';
import {
  bucketForWindow,
  parseKeyDetailFilters,
  resolveKeyDetailWindow,
} from '$lib/key-detail-filters.js';
import type { RateDefaults } from '$lib/key-caps.js';
import { clientTzOffsetMinutes, resolveWindow } from '$lib/requests-filters.js';
import type { PageLoad } from './$types.js';

// Key detail load (SPA): the page is ABOUT one key, so the key record is a HARD
// dependency — an unknown id throws 404 (the SvelteKit error page). Everything
// else is SUPPLEMENTARY observability and fails SOFT independently (a zeroed
// stats panel / no "today" line rather than an error page), exactly like the
// dashboard. The window (preset OR custom date range) and the tab live in the URL, so
// this re-runs on every filter change / back-button. The request list and the memory
// summary are NOT loaded here: their tabs fetch their own data when opened.

export const load: PageLoad = async ({ params, url }) => {
  const keyId = params.keyId;

  // getKey returns null ONLY for a genuine 404; every other failure (500/503,
  // network) throws and propagates as a real load error — we must not mask an
  // admin-API outage as "key not found".
  const key = await getKey(keyId);
  if (!key) throw error(404, 'API key not found');

  const filters = parseKeyDetailFilters(url.searchParams);
  const now = Date.now();
  const { start, end } = resolveKeyDetailWindow(filters, now);
  const bucket = bucketForWindow(start, end);
  const tzOffsetMinutes = clientTzOffsetMinutes();

  // Stats, today's headline numbers and the lane names (for the Edit dialog) are
  // independent once the key is known. Start them together so the page waits for the
  // slowest rather than the sum; each read still fails soft.
  const aggPromise = (async (): Promise<DashboardStats> => {
    try {
      return await getStats({ key_id: keyId, start, end, bucket, tzOffsetMinutes });
    } catch {
      return EMPTY_STATS;
    }
  })();
  // The overview's "today" line is the same per-key rollup the keys list shows, whatever
  // window the usage tab is on.
  const todayPromise = (async (): Promise<KeyUsage | null> => {
    try {
      const rows = await getKeysUsage({ start: resolveWindow('today', now).start });
      return rows.find((row) => row.key_id === keyId) ?? null;
    } catch {
      return null;
    }
  })();
  const lanesPromise = (async (): Promise<string[]> => {
    try {
      return (await listLanes()).map((lane) => lane.name);
    } catch {
      return [];
    }
  })();
  // The system-wide per-minute defaults, so "follows system default" can say what that is.
  const ratePromise = (async (): Promise<RateDefaults | null> => {
    try {
      const settings = await getSettings();
      return {
        enabled: settings.rate_limit_enabled,
        rpm: settings.rate_limit_default_rpm,
        tpm: settings.rate_limit_default_tpm,
      };
    } catch {
      return null;
    }
  })();
  const [agg, todayUsage, lanes, rateDefaults] = await Promise.all([
    aggPromise,
    todayPromise,
    lanesPromise,
    ratePromise,
  ]);

  // Headline cards from the SQL aggregate (real totals over the window, not a
  // sample) — same derivation as the dashboard so the numbers read identically.
  const t = agg.totals;
  const successRate = t.requests === 0 ? null : Math.round((t.okCount / t.requests) * 100);
  // Cache hit rate: share of input (prompt) tokens served from cache (cached ⊆
  // prompt). null when the window has no input tokens — same derivation as the
  // dashboard so the per-key number reads identically.
  const cacheHitRate =
    t.promptTokens === 0 ? null : Math.round((t.cachedTokens / t.promptTokens) * 100);

  return {
    key,
    keyId,
    filters,
    bucket,
    agg,
    todayUsage,
    lanes,
    rateDefaults,
    stats: {
      total: t.requests,
      ok: t.okCount,
      errors: t.errorCount,
      successRate,
      avgLatency: t.avgLatencyMs === null ? null : Math.round(t.avgLatencyMs),
      avgTps: t.avgTps,
      totalCost: t.totalCostUsd,
      totalTokens: t.promptTokens + t.completionTokens,
      inputTokens: t.promptTokens,
      outputTokens: t.completionTokens,
      cachedTokens: t.cachedTokens,
      cacheHitRate,
    },
  };
};
