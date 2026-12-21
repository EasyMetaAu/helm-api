<script lang="ts">
  import { modelShareRows, PageHeader, trendPoints } from '@helm/ui';
  import { untrack } from 'svelte';
  import { goto, invalidateAll } from '$app/navigation';
  import { base } from '$app/paths';
  import type { RequestListItem } from '$lib/api/requests.js';
  import type { DashboardStats } from '$lib/api/stats.js';
  import ModelShareCard from '$lib/components/ModelShareCard.svelte';
  import OnboardingChecklist from '$lib/components/OnboardingChecklist.svelte';
  import OverviewAttention from '$lib/components/OverviewAttention.svelte';
  import RangeBar from '$lib/components/RangeBar.svelte';
  import RefreshControl from '$lib/components/RefreshControl.svelte';
  import RequestsTable from '$lib/components/RequestsTable.svelte';
  import TokenTrendChart from '$lib/components/TokenTrendChart.svelte';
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
    data,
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

  const stats = $derived(data.stats);
  // Speed number without its unit: the unit renders beside it as a smaller .kpi-unit.
  const avgTps = $derived(formatTps(stats.avgTps, (value) => value));
  const recent = $derived(data.items.slice(0, 10));

  // The delta baseline differs by view: the TODAY view compares today-so-far against
  // yesterday's FULL day, the YESTERDAY view a full day against the full day before.
  // The label says exactly that so a morning "↓43%" is not misread as an outage.
  const comparisonLabel = $derived(
    data.range === 'yesterday' ? $t('vs the full day before') : $t("vs yesterday's full day"),
  );

  // ── Charts (presentation shaping lives in @helm/ui, shared with the portal) ──
  const trend = $derived(trendPoints(data.agg.series));
  const modelRows = $derived(
    modelShareRows(
      data.agg.byModel.map((m) => ({
        // Legacy/unstamped rows carry a null model → an honest localized label.
        name: m.servedModel ?? $t('unknown'),
        tokens: m.totalTokens,
        cost: m.costUsd,
      })),
      { otherLabel: $t('Other') },
    ),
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
    customStart = data.startDate ?? '';
    customEnd = data.endDate ?? '';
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
</script>

<!-- The page root is the size container: every breakpoint below is about the room the
     content actually has (sidebar included), not the window. 6 KPI columns from 96rem,
     the recent-requests rail beside the charts from 140rem. -->
<div class="@container w-full px-4 py-6 md:px-8 md:py-8" data-testid="overview">
  <PageHeader
    class="mb-4"
    title={$t('Overview')}
    description={$t(
      'A live snapshot of how the gateway is routing requests right now, plus shortcuts to manage it.',
    )}
  >
    {#snippet secondary()}
      <!-- Refresh now + auto-refresh cadence; icon-only on phones. Re-runs the loader,
           covering stats, comparisons, charts, and the recent requests in one pass. -->
      <RefreshControl onRefresh={() => invalidateAll()} />
    {/snippet}
  </PageHeader>

  <RangeBar
    class="mb-4"
    range={data.range}
    bind:start={customStart}
    bind:end={customEnd}
    active={customActive}
    max={today}
    onselect={selectRange}
    onapply={applyCustom}
    onclear={clearCustom}
  />

  <!-- Day-over-day delta, shown under a volume card on the TODAY / YESTERDAY views.
       The tooltip surfaces the baseline so the % is transparent. null pct / no
       comparison loaded → renders nothing. -->
  {#snippet deltaBadge(
    d: { pct: number | null; base: number } | undefined,
    fmt: (n: number) => string,
  )}
    {#if d && d.pct !== null}
      <div
        class="kpi-delta"
        title={data.range === 'yesterday'
          ? $t('Day before yesterday: {value}', { value: fmt(d.base) })
          : $t('Yesterday: {value}', { value: fmt(d.base) })}
      >
        {d.pct >= 0 ? '↑' : '↓'}{Math.abs(d.pct)}% {comparisonLabel}
      </div>
    {/if}
  {/snippet}

  <!-- One DOM, two layouts: stacked below 140rem; from there the left column holds
       attention / checklist / KPIs / charts and the recent requests ride in a right rail. -->
  <div
    class="grid gap-4 @min-[140rem]:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] @min-[140rem]:items-start"
  >
    <div class="flex min-w-0 flex-col gap-4">
      {#await data.sources then sources}
        <OverviewAttention summary={attentionFor(sources)} />
        <OnboardingChecklist state={onboardingFor(sources)} onlanes={markLanesVisited} />
      {/await}

      <!-- KPI row: 2 columns on a phone, 3 from 48rem, 6 from 96rem. -->
      <div class="grid grid-cols-2 gap-3 @3xl:grid-cols-3 @min-[96rem]:grid-cols-6 lg:gap-4">
        <div class="card kpi" data-testid="stat-requests">
          <div class="kpi-label">{$t('Requests')}</div>
          <div class="kpi-value">{formatCount(stats.total)}</div>
          {@render deltaBadge(data.compare?.requests, formatCount)}
        </div>
        <div class="card kpi" data-testid="stat-success">
          <div class="kpi-label">{$t('Success rate')}</div>
          <div class="kpi-value">{stats.successRate === null ? '—' : `${stats.successRate}%`}</div>
          <div class="kpi-delta">
            {#if stats.errors > 0}
              <a data-testid="stat-errors-link" class="link-inline" href={errorsHref}>
                {$t('Errors: {count}', { count: formatCount(stats.errors) })}
              </a>
            {:else}
              {$t('Errors: {count}', { count: formatCount(stats.errors) })}
            {/if}
          </div>
        </div>
        <div class="card kpi" data-testid="stat-latency">
          <div class="kpi-label">{$t('Avg latency')}</div>
          <div class="kpi-value">
            {stats.avgLatency === null ? '—' : formatDurationMs(stats.avgLatency)}
          </div>
        </div>
        <div class="card kpi">
          <div
            class="kpi-label"
            title={$t(
              'Tokens generated per second (output ÷ generation time), averaged over streamed requests.',
            )}
          >
            {$t('Avg TPS')}
          </div>
          <div data-testid="stat-avg-tps" class="kpi-value">
            {avgTps}{#if avgTps !== '—'}<span class="kpi-unit">{$t('tok/s')}</span>{/if}
          </div>
        </div>
        <div class="card kpi" data-testid="stat-spend">
          <div class="kpi-label">{$t('Spend')}</div>
          <div class="kpi-value">{formatUsd(stats.totalCost)}</div>
          {@render deltaBadge(data.compare?.totalCost, formatUsd)}
        </div>
        <!-- ONE token card: the total is the headline, the split sits on a small line
             (the real SQL aggregate over the window, not a sampled client-side reduce). -->
        <div class="card kpi col-span-2 @3xl:col-span-1" data-testid="stat-tokens">
          <div class="kpi-label">{$t('Total tokens')}</div>
          <div class="kpi-value">{formatTokens(stats.totalTokens)}</div>
          {@render deltaBadge(data.compare?.totalTokens, formatTokens)}
          <div class="kpi-delta flex flex-wrap gap-x-2">
            <span>{$t('Input')} {formatTokens(stats.inputTokens)}</span>
            <span>{$t('Output')} {formatTokens(stats.outputTokens)}</span>
            <span>{$t('Cached')} {formatTokens(stats.cachedTokens)}</span>
          </div>
          <!-- Hidden when the window had no input tokens (rate is null): never "—%". -->
          {#if stats.cacheHitRate !== null}
            <div class="kpi-delta">
              {$t('Hit rate: {rate}', { rate: `${stats.cacheHitRate}%` })}
            </div>
          {/if}
        </div>
      </div>

      <!-- Charts: trend 8 columns, model share 4 (both LayerChart, client-only). -->
      <div class="grid grid-cols-1 gap-4 @min-[64rem]:grid-cols-12">
        <section class="card @min-[64rem]:col-span-8" data-testid="trend-card">
          <h2 class="section-header mb-3">{$t('Token usage over time')}</h2>
          {#if trend.length > 0}
            <TokenTrendChart points={trend} bucket={data.bucket} />
          {:else}
            <div class="empty-state">{$t('No token usage recorded in this window yet.')}</div>
          {/if}
        </section>
        <section class="card @min-[64rem]:col-span-4" data-testid="model-share-card">
          <h2 class="section-header mb-3">{$t('Tokens by model')}</h2>
          {#if modelRows.length > 0}
            <ModelShareCard rows={modelRows} />
          {:else}
            <div class="empty-state">{$t('No token usage recorded in this window yet.')}</div>
          {/if}
        </section>
      </div>
    </div>

    <!-- Recent requests: under the charts, or the right rail on an ultrawide screen. -->
    <section class="min-w-0" data-testid="recent-requests">
      <div class="mb-1 flex items-center justify-between">
        <h2 class="section-header">{$t('Recent requests')}</h2>
        <a class="link-inline text-sm font-medium" href={viewAllHref}>
          {$t('View all')} →
        </a>
      </div>
      <p class="section-desc mb-3">
        {$t('The latest requests and how the gateway picked a lane for each one.')}
      </p>

      {#if recent.length === 0}
        <div class="empty-state">
          {$t(
            'No requests recorded yet. Point a client at the gateway to see routing activity here.',
          )}
        </div>
      {:else}
        <RequestsTable items={recent} {detailHref} keyHref={keyFilterHref} variant="recent" />
      {/if}
    </section>
  </div>
</div>
