<script lang="ts">
  import {
    Card,
    CardGrid,
    createPagedLoader,
    FactGrid,
    InfiniteSentinel,
    ModelShare,
    Page,
    type PagedState,
    rankModels,
    SectionNav,
    StatStrip,
    TrendLegend,
    trendLegend,
    trendPoints,
  } from '@helm/ui';
  import { onMount, untrack } from 'svelte';
  import { goto, pushState, replaceState } from '$app/navigation';
  import { base } from '$app/paths';
  import { page } from '$app/stores';
  import type { ApiKeyView, KeyUsage } from '$lib/api/keys.js';
  import { listRequests, type RequestListItem } from '$lib/api/requests.js';
  import type { DashboardStats } from '$lib/api/stats.js';
  import ConnectClientDialog from '$lib/components/ConnectClientDialog.svelte';
  import KeyActionsMenu from '$lib/components/KeyActionsMenu.svelte';
  import KeyDialogs from '$lib/components/KeyDialogs.svelte';
  import KeyMemoryTab from '$lib/components/KeyMemoryTab.svelte';
  import KeyStatus from '$lib/components/KeyStatus.svelte';
  import ModelDonut from '$lib/components/ModelDonut.svelte';
  import RangeBar from '$lib/components/RangeBar.svelte';
  import RecentRequests from '$lib/components/RecentRequests.svelte';
  import TokenTrendChart from '$lib/components/TokenTrendChart.svelte';
  import type { TrendBucket } from '$lib/dashboard-chart.js';
  import {
    formatCount,
    formatDurationMs,
    formatNumber,
    formatTimestamp,
    formatTokens,
    formatTps,
    formatUsd,
  } from '$lib/format.js';
  import { enumLabel } from '$lib/format/enum-labels.js';
  import { keyActionsFor } from '$lib/key-actions.js';
  import {
    budgetParts,
    limitSummary,
    memoryText,
    overBudgetText,
    type RateDefaults,
  } from '$lib/key-caps.js';
  import {
    KEY_DETAIL_DEFAULT_RANGE,
    KEY_DETAIL_SECTIONS,
    type KeyDetailFilters,
    type KeyDetailSection,
    keyDetailFiltersToSearch,
    parseKeyDetailFilters,
    resolveKeyDetailWindow,
  } from '$lib/key-detail-filters.js';
  import {
    filtersToSearch,
    REQUESTS_BATCH_SIZE,
    type RangeKey,
    todayLocalDate,
  } from '$lib/requests-filters.js';
  import { locale, t } from '$lib/i18n';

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
      key: ApiKeyView;
      keyId: string;
      filters: KeyDetailFilters;
      bucket: TrendBucket;
      stats: Stats;
      agg: DashboardStats;
      todayUsage: KeyUsage | null;
      lanes: string[];
      rateDefaults: RateDefaults | null;
    };
  } = $props();

  // A page is ABOUT one key. The key record comes from the loader; a change made here
  // (pause, rotate, revoke, edit) is merged on top at once and replaced by the fresh
  // record whenever the page loads again.
  let patch = $state<Partial<ApiKeyView>>({});
  $effect(() => {
    void data.key;
    patch = {};
  });
  const key = $derived<ApiKeyView>({ ...data.key, ...patch });
  const stats = $derived(data.stats);
  const can = $derived(keyActionsFor(key));

  let dialogs = $state<KeyDialogs>();
  let showConnect = $state(false);

  function onChange(_keyId: string, next: Partial<ApiKeyView>): void {
    patch = { ...patch, ...next };
  }
  // A permanently deleted key has no page any more: go back to the list.
  function onRemove(): void {
    void goto(`${base}/keys`);
  }

  // ── URL state: the page is one flat column ────────────────────────────────────────
  // `?section=` says which part the reader is on (an old `?tab=` link lands on the same
  // part and is rewritten once); `range` / `start` / `end` is the window of Usage and
  // Requests. A window change loads the page again; moving between sections does not.
  // The address bar (`location`), not `$page.url`, is the source of truth: the shallow
  // `pushState` / `replaceState` write it at once but never move `page.url` (nor re-run the load),
  // so after them `$page.url` and `data.filters` are stale.
  const addressSection = (): KeyDetailSection =>
    parseKeyDetailFilters(new URLSearchParams(location.search)).section ?? 'overview';
  let activeSection = $state<KeyDetailSection>(addressSection());
  // The top of the page needs no scroll; a section named in the address does.
  const linkedSection = $derived(activeSection === 'overview' ? undefined : activeSection);

  function go(next: KeyDetailFilters): void {
    const qs = keyDetailFiltersToSearch({ ...next, section: activeSection });
    void goto(qs ? `?${qs}` : '?', { keepFocus: true, noScroll: true });
  }
  const sectionSearch = (section: KeyDetailSection): string =>
    `?${keyDetailFiltersToSearch({ ...data.filters, section })}`;
  function pushSection(id: string): void {
    activeSection = id as KeyDetailSection;
    pushState(sectionSearch(activeSection), {});
  }
  function replaceSection(id: string): void {
    activeSection = id as KeyDetailSection;
    replaceState(sectionSearch(activeSection), {});
  }
  // Moving to a section from a link inside the page ("See usage"): scroll there and add a
  // history entry, like the bar does.
  function jumpTo(event: MouseEvent, id: KeyDetailSection): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    document.getElementById(id)?.scrollIntoView({ block: 'start' });
    pushSection(id);
  }
  // Back / forward between sections (and a pasted link) follow the address bar.
  // Our own writes already match `activeSection`, so they re-emit `$page` without a change here.
  $effect(() => {
    void $page; // fires after every navigation, shallow or real
    const next = addressSection();
    if (next !== untrack(() => activeSection)) {
      document.getElementById(next)?.scrollIntoView({ block: 'start' });
      activeSection = next;
    }
  });
  onMount(() => {
    if (new URLSearchParams(location.search).has('tab')) {
      const qs = keyDetailFiltersToSearch(data.filters);
      replaceState(qs ? `?${qs}` : '?', {});
    }
  });

  const SECTION_LABELS: Record<KeyDetailSection, string> = {
    overview: 'Overview',
    usage: 'Usage',
    memory: 'Memory',
    requests: 'Requests',
  };
  const sectionItems = $derived(
    KEY_DETAIL_SECTIONS.map((id) => ({
      id,
      label: $t(SECTION_LABELS[id]),
      testid: `key-tab-${id}`,
    })),
  );

  // Custom day inputs mirror the loaded filters, re-synced on navigation so the back
  // button / a shared link populate them.
  let customStart = $state(untrack(() => data.filters.startDate) ?? '');
  let customEnd = $state(untrack(() => data.filters.endDate) ?? '');
  $effect(() => {
    customStart = data.filters.startDate ?? '';
    customEnd = data.filters.endDate ?? '';
  });
  // Future days have no data → cap both pickers at the viewer's local today.
  const today = todayLocalDate();
  const customActive = $derived(Boolean(data.filters.startDate && data.filters.endDate));

  // Picking a preset clears any custom range.
  function selectRange(range: RangeKey): void {
    go({ range });
  }
  function applyCustom(): void {
    if (!customStart || !customEnd) return;
    go({ range: data.filters.range, startDate: customStart, endDate: customEnd });
  }
  function clearCustom(): void {
    go({ range: KEY_DETAIL_DEFAULT_RANGE });
  }

  // ── Usage: the same numbers and charts as the Overview page, for this key ─────────
  const avgTps = $derived(formatTps(stats.avgTps, (value) => value));
  const trend = $derived(trendPoints(data.agg.series));
  const ranking = $derived(
    rankModels(
      data.agg.byModel.map((m) => ({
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
  const usageStats = $derived([
    {
      key: 'requests',
      label: $t('Requests'),
      value: formatCount(stats.total),
      testid: 'stat-requests',
    },
    {
      key: 'success',
      label: $t('Success rate'),
      value: stats.successRate === null ? '—' : `${stats.successRate}%`,
      hint: $t('Errors: {count}', { count: formatCount(stats.errors) }),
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
      value: avgTps,
      unit: avgTps !== '—' ? $t('tok/s') : undefined,
      testid: 'stat-avg-tps',
    },
    {
      key: 'spend',
      label: $t('Spend'),
      value: formatUsd(stats.totalCost),
      testid: 'stat-spend',
    },
    {
      key: 'tokens',
      label: $t('Total tokens'),
      value: formatTokens(stats.totalTokens),
      hint: [
        `${$t('Input')} ${formatTokens(stats.inputTokens)}`,
        `${$t('Output')} ${formatTokens(stats.outputTokens)}`,
        `${$t('Cached')} ${formatTokens(stats.cachedTokens)}`,
        ...(stats.cacheHitRate !== null
          ? [$t('Hit rate: {rate}', { rate: `${stats.cacheHitRate}%` })]
          : []),
      ].join(' · '),
      testid: 'stat-tokens',
    },
  ]);

  // ── Requests: this key's requests, loaded batch by batch as you scroll ────────────
  // Nothing is fetched until the section is within a screen of the viewport; after that
  // the list starts over whenever the window or the key changes. The window is fixed
  // when a list (re)starts so every batch shares it.
  let paged = $state<PagedState<RequestListItem>>({
    items: [],
    total: null,
    loading: false,
    error: false,
    done: false,
  });
  let activeWindow: { start: number; end: number } = { start: 0, end: 0 };
  let activeKeyId = untrack(() => data.keyId);
  const loader = createPagedLoader<RequestListItem>({
    pageSize: REQUESTS_BATCH_SIZE,
    key: (r) => r.request_id,
    onChange: (s) => (paged = s),
    fetchPage: async (page, pageSize) => {
      const res = await listRequests({
        keyId: activeKeyId,
        start: activeWindow.start,
        end: activeWindow.end,
        page,
        pageSize,
      });
      return { items: res.items, total: res.total };
    },
  });

  let requestsNear = $state(false);
  const requestsScope = $derived(
    requestsNear
      ? `${data.keyId}|${keyDetailFiltersToSearch({ ...data.filters, section: 'overview' })}`
      : '',
  );
  $effect(() => {
    if (!requestsScope) return;
    untrack(() => {
      activeKeyId = data.keyId;
      activeWindow = resolveKeyDetailWindow(data.filters, Date.now());
      void loader.reset();
    });
  });

  // The way "all requests" of this key opens the global list on the same window.
  const viewAllRequestsHref = $derived.by(() => {
    const qs = filtersToSearch({
      range: data.filters.range,
      startDate: data.filters.startDate,
      endDate: data.filters.endDate,
      keyId: data.keyId,
    });
    return `${base}/requests${qs ? `?${qs}` : ''}`;
  });

  // A request opened from here carries THIS section as `from`, so its Back link and its
  // previous / next arrows return to (and walk) this key's list, not the global one.
  function detailHref(traceId: string): string {
    const qs = keyDetailFiltersToSearch({ ...data.filters, section: 'requests' });
    const from = `${base}/keys/${encodeURIComponent(data.keyId)}${qs ? `?${qs}` : ''}`;
    return `${base}/requests/${encodeURIComponent(traceId)}?from=${encodeURIComponent(from)}`;
  }
  function sessionHref(sessionRef: string): string {
    return `${base}/requests?${filtersToSearch({ range: 'all', sessionRef })}`;
  }

  // ── Today ─────────────────────────────────────────────────────────────────────────
  const todayStats = $derived(
    data.todayUsage
      ? [
          {
            key: 'requests',
            label: $t('Requests'),
            value: formatCount(data.todayUsage.requests),
            testid: 'today-requests',
          },
          {
            key: 'errors',
            label: $t('Errors'),
            value: formatCount(data.todayUsage.error_count),
            tone: data.todayUsage.error_count > 0 ? ('danger' as const) : undefined,
            testid: 'today-errors',
          },
          {
            key: 'tokens',
            label: $t('Total tokens'),
            value: formatTokens(data.todayUsage.total_tokens),
            testid: 'today-tokens',
          },
          {
            key: 'spend',
            label: $t('Spend'),
            value: formatUsd(data.todayUsage.cost_usd),
            testid: 'today-spend',
          },
        ]
      : [],
  );

  // The weekly budget is the one cap whose use the key record carries; show how much of
  // it is gone, spend first, then tokens, then requests.
  const budgetBar = $derived.by(() => {
    const weekly = key.weekly_budget;
    if (!weekly) return null;
    const unit = weekly.spend_usd
      ? { label: $t('Spend (USD)'), value: weekly.spend_usd, format: formatUsd }
      : weekly.tokens
        ? { label: $t('Tokens'), value: weekly.tokens, format: formatTokens }
        : weekly.requests
          ? { label: $t('Requests'), value: weekly.requests, format: formatCount }
          : null;
    if (!unit || unit.value.limit <= 0) return null;
    return {
      label: unit.label,
      used: unit.format(unit.value.used),
      limit: unit.format(unit.value.limit),
      percent: Math.min(100, (unit.value.used / unit.value.limit) * 100),
    };
  });

  // ── Configuration ─────────────────────────────────────────────────────────────────
  const lanesText = $derived(
    key.allowed_lanes === null
      ? $t('All lanes')
      : key.allowed_lanes.length === 0
        ? $t('None')
        : key.allowed_lanes.join(', '),
  );
  const accessFacts = $derived([
    { label: $t('Role'), value: $t(enumLabel('role', key.role)) },
    { label: $t('Allowed lanes'), value: lanesText },
    {
      label: $t('Models'),
      value: key.allow_custom_model ? $t('Can use any model directly') : $t('Only through lanes'),
    },
    { label: $t('Fast mode'), value: key.allow_fast_mode ? $t('yes') : $t('no') },
  ]);
  const limits = $derived(limitSummary(key, data.rateDefaults, $t));
  const budget = $derived(budgetParts(key, $t));
  const memory = $derived(memoryText(key, $t));
  const memoryHref = $derived(`${base}/memory?key=${encodeURIComponent(data.keyId)}`);
  const contentText = $derived(
    key.request_content_mode === 'none'
      ? $t('Metadata only')
      : key.request_content_mode === 'payload'
        ? $t('Full payload for every request')
        : key.request_content_mode === 'session'
          ? $t('Incremental transcript per session')
          : $t('Inherit system setting'),
  );
  const weeklyUnits = $derived(
    key.weekly_budget
      ? [
          { label: $t('Requests'), unit: key.weekly_budget.requests },
          { label: $t('Tokens'), unit: key.weekly_budget.tokens },
          { label: $t('Spend (USD)'), unit: key.weekly_budget.spend_usd },
        ].filter((entry) => entry.unit)
      : [],
  );
</script>

{#snippet budgetValue()}
  <span data-testid="key-budget" class="block">
    {budget.join(' · ')}
    <span class="block font-normal text-ink-muted">{overBudgetText(key, $t)}</span>
    {#if key.weekly_budget}
      <span class="mt-1 block font-normal">
        {$t('Next reset')}: {formatTimestamp(key.weekly_budget.resets_at, $locale)}
      </span>
      {#each weeklyUnits as item (item.label)}
        {#if item.unit}
          <span class="mt-1 block font-normal">
            {item.label}: {$t('{used} used, {remaining} remaining of {limit}', {
              used: formatNumber(Number(item.unit.used.toFixed(6)), $locale),
              remaining: formatNumber(Number(Math.max(0, item.unit.remaining).toFixed(6)), $locale),
              limit: formatNumber(item.unit.limit, $locale),
            })}
          </span>
        {/if}
      {/each}
    {/if}
  </span>
{/snippet}

{#snippet memoryValue()}
  <span>
    {memory ?? $t('Memory off')}
    <!-- Jump to this key's memory (its account + default project scope) so an operator can
         browse/curate what it has learned. Shown even when memory is OFF: switching it off
         doesn't erase what the key already learned, and the memory page resolves the scope
         from the key's config regardless of mode. -->
    <a class="link-inline ml-1" href={memoryHref}>{$t('Manage memory')} →</a>
  </span>
{/snippet}

{#snippet usageActions()}
  <RangeBar
    range={data.filters.range}
    bind:start={customStart}
    bind:end={customEnd}
    active={customActive}
    max={today}
    variant="segmented"
    onselect={selectRange}
    onapply={applyCustom}
    onclear={clearCustom}
  />
{/snippet}

{#snippet trendLegendActions()}
  <TrendLegend items={legend} />
{/snippet}

{#snippet requestsActions()}
  {#if paged.total !== null}
    <span data-testid="key-requests-total" class="text-body text-ink-muted">
      {$t('{count} in window', { count: formatNumber(paged.total, $locale) })}
    </span>
  {/if}
  <a data-testid="view-all-requests" class="link-inline text-body" href={viewAllRequestsHref}
    >{$t('View all requests for this key')} →</a
  >
{/snippet}

<Page
  title={key.name || $t('Unnamed')}
  description={key.role === 'root'
    ? $t('Management plane only — do not feed production traffic.')
    : undefined}
  testid="key-page"
  canvas
>
  {#snippet titleExtra()}
    <code class="font-mono text-body text-ink-muted">{key.prefix}</code>
    <KeyStatus {key} />
    <span class={key.role === 'root' ? 'badge-warning' : 'badge-neutral'}
      >{$t(enumLabel('role', key.role))}</span
    >
  {/snippet}
  {#snippet secondary()}
    <div class="flex flex-wrap items-center gap-2" data-testid="key-action-bar">
      {#if can.edit}
        <button type="button" class="btn-primary" onclick={() => dialogs?.edit(key)}
          >{$t('Edit')}</button
        >
      {/if}
      {#if can.toggle}
        <button
          type="button"
          class="btn-secondary"
          disabled={dialogs?.busy().changing != null}
          onclick={() => void dialogs?.toggleSuspended(key)}
          >{key.suspended ? $t('Enable') : $t('Disable')}</button
        >
      {/if}
      {#if can.rotate}
        <button type="button" class="btn-secondary" onclick={() => dialogs?.askRotate(key.key_id)}
          >{$t('Rotate')}</button
        >
      {/if}
      <KeyActionsMenu {key} {dialogs} scope="more" onconnect={() => (showConnect = true)} />
    </div>
  {/snippet}

  <KeyDialogs
    bind:this={dialogs}
    lanes={data.lanes}
    findKey={() => key}
    onchange={onChange}
    onremove={onRemove}
  />
  {#if showConnect}
    <ConnectClientDialog onclose={() => (showConnect = false)} />
  {/if}

  <SectionNav
    items={sectionItems}
    active={linkedSection}
    label={$t('Key sections')}
    onpush={pushSection}
    onreplace={replaceSection}
    testid="key-sections"
  />

  <!-- Canvas + cards on the 12-column grid: today (12), the three groups of settings (4 + 4 + 4
       on a wide page, 6 + 6 then 12 on a laptop), this period's numbers (12) with the trend (8)
       beside the model share (4), what the gateway remembered (12), then the requests (12).
       The cards that the section bar scrolls to carry its anchors. -->
  <CardGrid testid="key-grid">
    <Card id="overview" title={$t('Today')} padding="none" testid="key-today">
      {#snippet actions()}
        <a
          class="link-inline text-body"
          href={sectionSearch('usage')}
          onclick={(event) => jumpTo(event, 'usage')}>{$t('See usage')} →</a
        >
      {/snippet}
      {#if data.todayUsage}
        <StatStrip items={todayStats} variant="cells" testid="key-today-stats" />
      {:else}
        <p class="p-[var(--space-card)] text-body text-ink-muted" data-testid="today-empty">
          {$t('No requests from this key today.')}
        </p>
      {/if}
      {#if budgetBar}
        <div
          class="flex flex-col gap-1.5 border-t border-border-hair p-[var(--space-card)]"
          data-testid="today-budget"
        >
          <div class="flex flex-wrap items-baseline justify-between gap-x-4 text-body">
            <span class="text-ink-muted">{$t('Budget')} · {budgetBar.label}</span>
            <span class="tabular-nums text-ink">{budgetBar.used} {$t('of')} {budgetBar.limit}</span>
          </div>
          <div
            class="progress-track"
            role="progressbar"
            aria-label={$t('Budget')}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(budgetBar.percent)}
          >
            <div
              class="progress-bar {budgetBar.percent >= 90
                ? 'bg-danger'
                : budgetBar.percent >= 75
                  ? 'bg-warning'
                  : 'bg-ink-faint'}"
              style:width="{budgetBar.percent}%"
            ></div>
          </div>
        </div>
      {/if}
    </Card>

    <Card title={$t('Access')} span={{ base: 12, lg: 6, xl: 4 }} testid="key-access">
      <FactGrid items={accessFacts} layout="rows" />
    </Card>
    <Card title={$t('Content and memory')} span={{ base: 12, lg: 6, xl: 4 }} testid="key-content">
      <FactGrid
        items={[
          { label: $t('Request content storage'), value: contentText },
          { label: $t('Memory'), content: memoryValue },
        ]}
        layout="rows"
      />
    </Card>
    <Card title={$t('Limits')} span={{ base: 12, xl: 4 }} testid="key-limits-card">
      <div class="flex flex-col gap-3">
        <FactGrid
          items={limits.rows.map((row) =>
            row.id === 'budget'
              ? { label: row.label, content: budgetValue }
              : { label: row.label, value: row.value },
          )}
          min="13rem"
        />
        {#if limits.sentence}
          <p class="text-body text-ink-muted" data-testid="key-limits-default">
            {limits.sentence}
          </p>
        {/if}
      </div>
    </Card>

    <Card id="usage" title={$t('Usage')} actions={usageActions} padding="none" testid="key-usage">
      {#if stats.total === 0}
        <!-- One calm message, not nine tiles of "0" and "—". -->
        <div class="p-[var(--space-card)]" data-testid="key-usage-empty">
          <p class="text-body text-ink">
            {$t('This key has no requests in the selected period.')}
          </p>
          <p class="text-body text-ink-muted">
            {$t('Try a longer period to see its earlier usage.')}
          </p>
        </div>
      {:else}
        <StatStrip items={usageStats} variant="cells" testid="key-usage-stats" />
      {/if}
    </Card>

    {#if stats.total > 0}
      <Card
        title={$t('Token usage over time')}
        actions={trendLegendActions}
        span={{ base: 12, lg: 8 }}
        testid="trend-card"
      >
        {#if trend.length > 0}
          <TokenTrendChart points={trend} bucket={data.bucket} legend={false} />
        {:else}
          <p class="text-body text-ink-muted">
            {$t('No token usage recorded in this window yet.')}
          </p>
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
          <p class="text-body text-ink-muted">
            {$t('No token usage recorded in this window yet.')}
          </p>
        {/if}
      </Card>
    {/if}

    <KeyMemoryTab {key} />

    <Card
      id="requests"
      title={$t('Requests')}
      meta={$t('The period chosen under Usage applies here too.')}
      actions={requestsActions}
      padding={paged.items.length > 0 ? 'none' : 'md'}
      testid="key-requests"
    >
      {#if !requestsNear}
        <!-- Fires once the section is near the screen: that is when the first batch loads. -->
        <InfiniteSentinel onvisible={() => (requestsNear = true)} />
      {/if}

      {#if paged.items.length > 0}
        <RecentRequests items={paged.items} {detailHref} {sessionHref} showKey={false} detailed />
      {:else if requestsNear && !paged.loading && !paged.error}
        <p class="text-body text-ink-muted" data-testid="key-requests-empty">
          {$t('No requests for this key in the selected window.')}
        </p>
      {/if}

      {#if paged.loading}
        <div
          data-testid="key-requests-loading"
          class="flex items-center justify-center gap-2 py-4 text-body text-ink-muted"
          role="status"
        >
          {$t('Loading…')}
        </div>
      {:else if paged.error}
        <div class="flex flex-col items-center gap-2 py-4 text-body text-ink-muted">
          <p class="alert-error" data-testid="key-requests-error">
            {$t('Could not load requests.')}
          </p>
          <button type="button" class="btn-secondary" onclick={() => void loader.retry()}
            >{$t('Retry')}</button
          >
        </div>
      {/if}

      {#if requestsNear && !paged.done && !paged.error}
        <InfiniteSentinel watch={paged.items.length} onvisible={() => void loader.loadMore()} />
      {/if}
    </Card>
  </CardGrid>
</Page>
