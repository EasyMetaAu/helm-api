<script lang="ts">
  import { REFRESH_STORAGE } from '$lib/refresh';
  import {
    ModelDonut,
    RangeBar,
    RefreshControl,
    TokenTrendChart,
    Card,
    CardGrid,
    EmptyState,
    ModelShare,
    Page,
    rankModels,
    StatStrip,
    TrendLegend,
    trendLegend,
    trendPoints,
  } from '@helm/ui';
  import { untrack } from 'svelte';
  import { goto, invalidateAll } from '$app/navigation';
  import { _loadOverview } from './+page.js';
  import { base } from '$app/paths';
  import type { RequestListItem } from '$lib/api/requests.js';
  import type { DashboardStats } from '$lib/api/stats.js';
  import OnboardingChecklist from '$lib/components/OnboardingChecklist.svelte';
  import OverviewAttention from '$lib/components/OverviewAttention.svelte';
  import RecentRequests from '$lib/components/RecentRequests.svelte';
  import type { TrendBucket } from '$lib/dashboard-chart.js';
  import {
    formatCount,
    formatDurationMs,
    formatTokens,
    formatTps,
    formatUsd,
  } from '$lib/format.js';
  import { locale, t } from '$lib/i18n';
  import {
    deriveAttention,
    deriveOnboarding,
    type AttentionSummary,
    type OnboardingState,
  } from '$lib/overview-attention.js';
  import type { OverviewSources } from '$lib/overview-sources.js';
  import { filtersToSearch, type RangeKey, todayLocalDate } from '$lib/requests-filters.js';

  type Stats = {
    total: number;
    ok: number;
    errors: number;
    successRate: number | null;
    avgLatency: number | null;
    avgTps: number | null;
    totalCost: number | null;
    totalTokens: number;
    inputTokens: number;
    outputTokens: number;
    cachedTokens: number;
    cacheHitRate: number | null;
  };

  let {
    data: routeData,
  }: {
    data: {
      items: RequestListItem[];
      range: RangeKey;
      // Active custom calendar-day window (YYYY-MM-DD). Present only when a valid
      // start/end pair is in the URL — it overrides `range`.
      startDate?: string;
      endDate?: string;
      bucket: TrendBucket;
      stats: Stats;
      agg: DashboardStats;
      // Per-card vs-yesterday delta: pct (null = no baseline) + base (yesterday's
      // full-day value, shown in the tooltip). Whole object null unless the TODAY
      // view is active and yesterday had enough traffic to compare against.
      compare: Record<string, { pct: number | null; base: number }> | null;
      // The reads behind the attention strip and the checklist. A promise so the page
      // paints first; it never rejects (each source fails soft to null).
      sources?: Promise<OverviewSources>;
    };
  } = $props();

  // Navigation replaces the entire snapshot. A tick only updates the current view.
  let data = $derived(routeData);
  async function autoRefresh() {
    const current = routeData;
    const next = await _loadOverview(new URL(window.location.href), data);
    if (current === routeData) data = next;
    await next.sources;
  }

  // Keep both auxiliary components mounted until the new sources resolve.
  let sources = $state.raw<OverviewSources>();
  $effect(() => {
    let active = true;
    void data.sources?.then((next) => {
      if (active) sources = next;
    });
    return () => {
      active = false;
    };
  });

  const stats = $derived(data.stats);
  // Speed number without its unit: the unit renders beside it as a smaller .stat-unit.
  const avgTps = $derived(formatTps(stats.avgTps, (value) => value));
  const recent = $derived(data.items.slice(0, 10));

  // The delta baseline differs by view: the TODAY view compares today-so-far against
  // yesterday's FULL day, the YESTERDAY view a full day against the full day before.
  // The label says exactly that so a morning "↓43%" is not misread as an outage.
  const comparisonLabel = $derived(
    data.range === 'yesterday' ? $t('vs the full day before') : $t("vs yesterday's full day"),
  );
  // The card shows the short form; the exact baseline wording is the hover text.
  const comparisonShort = $derived(
    data.range === 'yesterday' ? $t('vs the day before') : $t('vs yesterday'),
  );

  // ── Charts (presentation shaping lives in @helm/ui, shared with the portal) ──
  const trend = $derived(trendPoints(data.agg.series));
  const ranking = $derived(
    rankModels(
      data.agg.byModel.map((m) => ({
        // Legacy/unstamped rows carry a null model → an honest localized label.
        name: m.servedModel ?? $t('unknown'),
        tokens: m.totalTokens,
        cost: m.costUsd,
      })),
      { otherLabel: $t('Other') },
    ),
  );
  const legend = $derived(
    trendLegend({
      input: $t('Input tokens'),
      cached: $t('Cached tokens'),
      output: $t('Output tokens'),
    }),
  );

  // ── Attention strip + new-instance checklist (loaded after first paint) ─────
  // "Opened the Lanes page" cannot be read from any data, so the checklist remembers the
  // click on this browser (see implementation-notes: lanes-step "visited" semantics).
  const LANES_VISITED_KEY = 'helm_admin_onboarding_lanes_visited';
  function readLanesVisited(): boolean {
    try {
      return localStorage.getItem(LANES_VISITED_KEY) === '1';
    } catch {
      return false;
    }
  }
  let lanesVisited = $state(untrack(readLanesVisited));
  function markLanesVisited(): void {
    lanesVisited = true;
    try {
      localStorage.setItem(LANES_VISITED_KEY, '1');
    } catch {
      // private mode: the step still ticks for this visit
    }
  }

  function attentionFor(sources: OverviewSources | undefined): AttentionSummary | null {
    // Nothing loaded → say nothing: "all good" would be a claim we cannot back.
    if (
      !sources ||
      (sources.oauthAccounts === null && sources.keyAccounts === null && sources.keys === null)
    ) {
      return null;
    }
    return deriveAttention(
      {
        nowMs: Date.now(),
        oauthAccounts: sources.oauthAccounts,
        keyAccounts: sources.keyAccounts,
        readyConnections: sources.readyConnections,
        keys: sources.keys,
        requests: stats.total,
        errors: stats.errors,
      },
      { range: data.range, startDate: data.startDate, endDate: data.endDate },
    );
  }
  function onboardingFor(sources: OverviewSources | undefined): OnboardingState | null {
    if (!sources) return null;
    return deriveOnboarding({
      accounts: sources.accounts,
      userKeys: sources.userKeys,
      requestsEver: sources.requestsEver,
      lanesVisited,
    });
  }

  // The dashboard window lives in the URL (?range=…) so the loader re-fetches and
  // the view is shareable / back-button friendly — 'today' is the default, written
  // as a clean URL (no query) to match the loader's fallback.
  const HOME_DEFAULT_RANGE: RangeKey = 'today';

  function selectRange(next: RangeKey): void {
    // A fresh querystring (no start/end) — picking a preset clears any custom range.
    const search = next === HOME_DEFAULT_RANGE ? '' : `range=${next}`;
    void goto(search ? `?${search}` : '?', { keepFocus: true, noScroll: true });
  }

  // Custom calendar-day window. The active window lives in the URL (?start=&end=) and
  // OVERRIDES the preset; these inputs mirror it, re-synced on navigation so a shared
  // link / back button repopulates them.
  let customStart = $state(untrack(() => data.startDate) ?? '');
  let customEnd = $state(untrack(() => data.endDate) ?? '');
  $effect(() => {
    customStart = routeData.startDate ?? '';
    customEnd = routeData.endDate ?? '';
  });
  // Future days have no data → cap both pickers at the viewer's local today.
  const today = todayLocalDate();
  const customActive = $derived(Boolean(data.startDate && data.endDate));

  function applyCustom(): void {
    if (!customStart || !customEnd) return;
    const qs = new URLSearchParams({ start: customStart, end: customEnd });
    void goto(`?${qs}`, { keepFocus: true, noScroll: true });
  }
  function clearCustom(): void {
    void goto('?', { keepFocus: true, noScroll: true });
  }

  // Links into the request list carry the active window (built with the list's own
  // serializer, so a custom range serializes to ?start=&end= and wins over the preset).
  function requestsHref(extra: { status?: 'error'; keyId?: string } = {}): string {
    const qs = filtersToSearch({
      range: data.range,
      startDate: data.startDate,
      endDate: data.endDate,
      ...extra,
    });
    return `${base}/requests${qs ? `?${qs}` : ''}`;
  }
  const viewAllHref = $derived(requestsHref());
  const errorsHref = $derived(requestsHref({ status: 'error' }));

  function detailHref(traceId: string): string {
    return `${base}/requests/${traceId}`;
  }
  // A row's Key cell links to the list pre-filtered to that key, on the same window.
  function keyFilterHref(keyId: string): string {
    return requestsHref({ keyId });
  }

  // ── The numbers, as ONE strip ────────────────────────────────────────────────
  // Day-over-day delta under a volume stat on the TODAY / YESTERDAY views. The hover text
  // carries the baseline so the % is transparent. null pct / no comparison → no delta line.
  function deltaOf(
    d: { pct: number | null; base: number } | undefined,
    fmt: (n: number) => string,
  ) {
    if (!d || d.pct === null) return undefined;
    return {
      text: `${Math.abs(d.pct)}% ${comparisonShort}`,
      trend: d.pct >= 0 ? ('up' as const) : ('down' as const),
      title: `${
        data.range === 'yesterday'
          ? $t('Day before yesterday: {value}', { value: fmt(d.base) })
          : $t('Yesterday: {value}', { value: fmt(d.base) })
      } · ${comparisonLabel}`,
    };
  }

  const tokensTitle = $derived(
    [
      `${$t('Input')} ${formatTokens(stats.inputTokens)}`,
      `${$t('Output')} ${formatTokens(stats.outputTokens)}`,
      `${$t('Cached')} ${formatTokens(stats.cachedTokens)}`,
      ...(stats.cacheHitRate !== null
        ? [$t('Hit rate: {rate}', { rate: `${stats.cacheHitRate}%` })]
        : []),
    ].join(' · '),
  );

  const tokensSplit = $derived(
    `${$t('In')} ${formatTokens(stats.inputTokens)} · ${$t('Out')} ${formatTokens(stats.outputTokens)}`,
  );
  const tokensCached = $derived(
    `${$t('Cached')} ${formatTokens(stats.cachedTokens)}${
      stats.cacheHitRate !== null ? ` (${stats.cacheHitRate}%)` : ''
    }`,
  );

  const statItems = $derived([
    {
      key: 'requests',
      label: $t('Requests'),
      value: formatCount(stats.total),
      delta: deltaOf(data.compare?.requests, formatCount),
      testid: 'stat-requests',
    },
    {
      key: 'success',
      label: $t('Success rate'),
      value: stats.successRate === null ? '—' : `${stats.successRate}%`,
      hint: errorsHint,
      testid: 'stat-success',
    },
    {
      key: 'latency',
      label: $t('Avg latency'),
      value: stats.avgLatency === null ? '—' : formatDurationMs(stats.avgLatency),
      testid: 'stat-latency',
    },
    {
      key: 'tps',
      label: $t('Avg TPS'),
      title: $t(
        'Tokens generated per second (output ÷ generation time), averaged over streamed requests.',
      ),
      value: avgTps,
      unit: avgTps === '—' ? undefined : $t('tok/s'),
      testid: 'stat-avg-tps',
    },
    {
      key: 'spend',
      label: $t('Spend'),
      value: formatUsd(stats.totalCost),
      delta: deltaOf(data.compare?.totalCost, formatUsd),
      testid: 'stat-spend',
    },
    // ONE token stat: the total is the headline, the split sits on its small lines (the
    // real SQL aggregate over the window, not a sampled client-side reduce).
    {
      key: 'tokens',
      label: $t('Total tokens'),
      value: formatTokens(stats.totalTokens),
      delta: deltaOf(data.compare?.totalTokens, formatTokens),
      hint: tokensHint,
      testid: 'stat-tokens',
    },
  ]);
</script>

{#snippet errorsHint()}
  {#if stats.errors > 0}
    <a data-testid="stat-errors-link" class="link-inline" href={errorsHref}>
      {$t('Errors: {count}', { count: formatCount(stats.errors) })}
    </a>
  {:else}
    {$t('Errors: {count}', { count: formatCount(stats.errors) })}
  {/if}
{/snippet}

{#snippet tokensHint()}
  <!-- Two short lines that fit a narrow cell; the full wording and the hit rate are the hover
       text. The rate is hidden when the window had no input tokens (null): never "—%". -->
  <span class="stat-cell-line" title={tokensTitle}>{tokensSplit}</span>
  <span class="stat-cell-line" title={tokensTitle}>{tokensCached}</span>
{/snippet}

{#snippet trendLegendActions()}
  <TrendLegend items={legend} />
{/snippet}

{#snippet viewAllAction()}
  <a class="link-inline text-body font-medium" href={viewAllHref}>
    {$t('View all')} →
  </a>
{/snippet}

<!-- Canvas + cards on a 12-column grid: the checklist on a fresh instance, the numbers as ONE
     strip card, then the trend (8) beside tokens by model (4) on a wide page, then the recent
     requests across the full width. The page head carries the title, the window (a segmented
     control) and refresh; the alert line sits under the title. -->
<Page
  title={$t('Overview')}
  description={$t(
    'A live snapshot of how the gateway is routing requests right now, plus shortcuts to manage it.',
  )}
  testid="overview"
  canvas
>
  {#snippet meta()}
    <OverviewAttention summary={attentionFor(sources)} />
  {/snippet}
  {#snippet secondary()}
    <RangeBar
      range={data.range}
      bind:start={customStart}
      bind:end={customEnd}
      active={customActive}
      max={today}
      variant="segmented"
      onselect={selectRange}
      onapply={applyCustom}
      onclear={clearCustom}
    >
      {#snippet trailing()}
        <!-- Refresh now + auto-refresh cadence; icon-only on phones. Re-runs the loader,
             covering stats, comparisons, charts, and the recent requests in one pass. -->
        <RefreshControl
          {...REFRESH_STORAGE}
          onRefresh={() => invalidateAll()}
          onAutoRefresh={autoRefresh}
        />
      {/snippet}
    </RangeBar>
  {/snippet}

  <CardGrid testid="overview-grid">
    <OnboardingChecklist state={onboardingFor(sources)} onlanes={markLanesVisited} />

    <Card padding="none" testid="overview-stats-card">
      <StatStrip items={statItems} variant="cells" testid="overview-stats" />
    </Card>

    <Card
      title={$t('Token usage over time')}
      actions={trendLegendActions}
      span={{ base: 12, lg: 8 }}
      testid="trend-card"
    >
      {#if trend.length > 0}
        <TokenTrendChart points={trend} bucket={data.bucket} legend={false} />
      {:else}
        <EmptyState title={$t('No token usage recorded in this window yet.')} />
      {/if}
    </Card>

    <Card title={$t('Tokens by model')} span={{ base: 12, lg: 4 }} testid="model-share-card">
      {#if ranking.top.length > 0}
        <ModelShare
          top={ranking.top}
          other={ranking.other}
          rest={ranking.rest}
          format={formatTokens}
          expandLabel={$t('Show {count} more models', { count: ranking.rest.length })}
          collapseLabel={$t('Show fewer models')}
          label={$t('Tokens by model')}
          testid="model-share"
        >
          {#snippet donut(sliceRows)}
            <ModelDonut rows={sliceRows} />
          {/snippet}
        </ModelShare>
      {:else}
        <EmptyState title={$t('No token usage recorded in this window yet.')} />
      {/if}
    </Card>

    <Card
      title={$t('Recent requests')}
      meta={$t('The latest requests and how the gateway picked a lane for each one.')}
      actions={viewAllAction}
      padding={recent.length === 0 ? 'md' : 'none'}
      testid="recent-requests"
    >
      {#if recent.length === 0}
        <EmptyState
          title={$t(
            'No requests recorded yet. Point a client at the gateway to see routing activity here.',
          )}
        />
      {:else}
        <RecentRequests items={recent} {detailHref} keyHref={keyFilterHref} />
      {/if}
    </Card>
  </CardGrid>
</Page>
