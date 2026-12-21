<script lang="ts">
  import {
    createPagedLoader,
    DetailTabs,
    InfiniteSentinel,
    modelShareRows,
    PageHeader,
    type PagedState,
    trendPoints,
  } from '@helm/ui';
  import { untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import { base } from '$app/paths';
  import type { ApiKeyView, KeyUsage } from '$lib/api/keys.js';
  import { listRequests, type RequestListItem } from '$lib/api/requests.js';
  import type { DashboardStats } from '$lib/api/stats.js';
  import ConnectClientDialog from '$lib/components/ConnectClientDialog.svelte';
  import KeyActionsMenu from '$lib/components/KeyActionsMenu.svelte';
  import KeyDialogs from '$lib/components/KeyDialogs.svelte';
  import KeyMemoryTab from '$lib/components/KeyMemoryTab.svelte';
  import KeyStatus from '$lib/components/KeyStatus.svelte';
  import ModelShareCard from '$lib/components/ModelShareCard.svelte';
  import RangeBar from '$lib/components/RangeBar.svelte';
  import RequestsTable from '$lib/components/RequestsTable.svelte';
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
  import { budgetParts, limitLabel, memoryText, overBudgetText } from '$lib/key-caps.js';
  import {
    KEY_DETAIL_DEFAULT_RANGE,
    KEY_DETAIL_TABS,
    type KeyDetailFilters,
    type KeyDetailTab,
    keyDetailFiltersToSearch,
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
  const tab = $derived<KeyDetailTab>(data.filters.tab ?? 'overview');

  let dialogs = $state<KeyDialogs>();
  let showConnect = $state(false);

  function onChange(_keyId: string, next: Partial<ApiKeyView>): void {
    patch = { ...patch, ...next };
  }
  // A permanently deleted key has no page any more: go back to the list.
  function onRemove(): void {
    void goto(`${base}/keys`);
  }

  // ── URL state: tab + window (the loader re-runs on every change) ──────────────────
  function go(next: KeyDetailFilters): void {
    const qs = keyDetailFiltersToSearch(next);
    void goto(qs ? `?${qs}` : '?', { keepFocus: true, noScroll: true });
  }
  function selectTab(id: string): void {
    go({ ...data.filters, tab: id as KeyDetailTab });
  }
  const TAB_LABELS: Record<KeyDetailTab, string> = {
    overview: 'Overview',
    usage: 'Usage',
    requests: 'Requests',
    memory: 'Memory',
  };
  const tabs = $derived(
    KEY_DETAIL_TABS.map((id) => ({ id, label: $t(TAB_LABELS[id]), testid: `key-tab-${id}` })),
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
    go({ range, tab: data.filters.tab });
  }
  function applyCustom(): void {
    if (!customStart || !customEnd) return;
    go({
      range: data.filters.range,
      startDate: customStart,
      endDate: customEnd,
      tab: data.filters.tab,
    });
  }
  function clearCustom(): void {
    go({ range: KEY_DETAIL_DEFAULT_RANGE, tab: data.filters.tab });
  }

  // ── Usage tab: the same cards and charts as the Overview page, for this key ───────
  const avgTps = $derived(formatTps(stats.avgTps, (value) => value));
  const trend = $derived(trendPoints(data.agg.series));
  const modelRows = $derived(
    modelShareRows(
      data.agg.byModel.map((m) => ({
        name: m.servedModel ?? $t('unknown'),
        tokens: m.totalTokens,
        cost: m.costUsd,
      })),
      { otherLabel: $t('Other') },
    ),
  );

  // ── Requests tab: this key's requests, loaded batch by batch as you scroll ────────
  // The window is fixed when a list (re)starts so every batch shares it.
  let paged = $state<PagedState<RequestListItem>>({
    items: [],
    total: null,
    loading: true,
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

  // The list starts over whenever the window or the key changes, and only while its tab
  // is the one on screen (the other tabs never fetch it).
  const requestsScope = $derived(
    tab === 'requests' ? `${data.keyId}|${keyDetailFiltersToSearch(data.filters)}` : '',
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

  // A request opened from here carries THIS tab as `from`, so its Back link and its
  // previous / next arrows return to (and walk) this key's list, not the global one.
  function detailHref(traceId: string): string {
    const qs = keyDetailFiltersToSearch({ ...data.filters, tab: 'requests' });
    const from = `${base}/keys/${encodeURIComponent(data.keyId)}${qs ? `?${qs}` : ''}`;
    return `${base}/requests/${encodeURIComponent(traceId)}?from=${encodeURIComponent(from)}`;
  }
  function sessionHref(sessionRef: string): string {
    return `${base}/requests?${filtersToSearch({ range: 'all', sessionRef })}`;
  }

  // ── Overview ──────────────────────────────────────────────────────────────────────
  const lanesText = $derived(
    key.allowed_lanes === null
      ? $t('All lanes')
      : key.allowed_lanes.length === 0
        ? $t('None')
        : key.allowed_lanes.join(', '),
  );
  const budget = $derived(budgetParts(key, $t));
  const memory = $derived(memoryText(key, $t));
  const memoryHref = $derived(`${base}/memory?key=${encodeURIComponent(data.keyId)}`);
  const usageTabHref = $derived(`?${keyDetailFiltersToSearch({ ...data.filters, tab: 'usage' })}`);
</script>

<!-- The page root is the size container: layout answers to the room the content has
     (the sidebar included), not the window. -->
<div class="@container w-full px-4 py-6 md:px-8 md:py-8" data-testid="key-page">
  <PageHeader
    class="mb-4"
    title={key.name || $t('Unnamed')}
    description={key.role === 'root'
      ? $t('Management plane only — do not feed production traffic.')
      : undefined}
  >
    {#snippet titleExtra()}
      <code class="font-mono text-sm text-ink-muted">{key.prefix}</code>
      <KeyStatus {key} />
      <span class={key.role === 'root' ? 'badge-warning' : 'badge-neutral'}
        >{$t(enumLabel('role', key.role))}</span
      >
    {/snippet}
    {#snippet secondary()}
      <div class="flex flex-wrap items-center gap-2" data-testid="key-action-bar">
        {#if can.edit}
          <button type="button" class="btn-secondary" onclick={() => dialogs?.edit(key)}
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
        {#if can.revoke}
          <button
            type="button"
            class="btn-danger-outline"
            onclick={() => dialogs?.askRevoke(key.key_id)}>{$t('Revoke')}</button
          >
        {/if}
        <KeyActionsMenu {key} {dialogs} scope="more" onconnect={() => (showConnect = true)} />
      </div>
    {/snippet}
  </PageHeader>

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

  <DetailTabs {tabs} active={tab} onselect={selectTab} label={$t('Key sections')} idPrefix="key" />

  <div
    role="tabpanel"
    id="key-panel"
    aria-labelledby="key-tab-{tab}"
    class="mt-4 flex min-w-0 flex-col gap-4"
  >
    {#if tab === 'overview'}
      <!-- Settings, in plain sentences, next to today's numbers. -->
      <div class="grid grid-cols-1 gap-4 @min-[64rem]:grid-cols-12">
        <section class="card @min-[64rem]:col-span-8" data-testid="key-settings">
          <h2 class="section-header mb-3">{$t('Configuration')}</h2>
          <div class="grid grid-cols-1 gap-x-8 gap-y-5 @min-[48rem]:grid-cols-2">
            <div>
              <h3 class="mb-2 text-caption font-semibold text-ink-muted">{$t('Access')}</h3>
              <dl class="flex flex-col gap-3 text-sm">
                <div>
                  <dt class="text-caption text-ink-muted">{$t('Role')}</dt>
                  <dd class="mt-0.5 text-ink-body">{$t(enumLabel('role', key.role))}</dd>
                </div>
                <div>
                  <dt class="text-caption text-ink-muted">{$t('Allowed lanes')}</dt>
                  <dd class="mt-0.5 text-ink-body">{lanesText}</dd>
                </div>
                <div>
                  <dt class="text-caption text-ink-muted">{$t('Models')}</dt>
                  <dd class="mt-0.5 text-ink-body">
                    {key.allow_custom_model
                      ? $t('Can use any model directly')
                      : $t('Only through lanes')}
                  </dd>
                </div>
                <div>
                  <dt class="text-caption text-ink-muted">{$t('Fast mode')}</dt>
                  <dd class="mt-0.5 text-ink-body">{key.allow_fast_mode ? $t('yes') : $t('no')}</dd>
                </div>
              </dl>
            </div>

            <div>
              <h3 class="mb-2 text-caption font-semibold text-ink-muted">{$t('Limits')}</h3>
              <dl class="flex flex-col gap-3 text-sm">
                <div>
                  <dt class="text-caption text-ink-muted">{$t('Rate limit')}</dt>
                  <dd class="mt-0.5 text-ink-body">
                    {$t('RPM')}: {limitLabel(key.rate_limit_rpm, $t)} · {$t('TPM')}: {limitLabel(
                      key.rate_limit_tpm,
                      $t,
                    )}
                  </dd>
                </div>
                <div>
                  <dt class="text-caption text-ink-muted">{$t('Concurrency')}</dt>
                  <dd class="mt-0.5 text-ink-body">{key.concurrency_limit ?? $t('Unlimited')}</dd>
                </div>
                <div>
                  <dt class="text-caption text-ink-muted">{$t('Max reasoning effort')}</dt>
                  <dd class="mt-0.5 text-ink-body">
                    {key.max_reasoning_effort
                      ? $t(enumLabel('effort', key.max_reasoning_effort))
                      : $t('No cap')}
                  </dd>
                </div>
                <div>
                  <dt class="text-caption text-ink-muted">{$t('Budget')}</dt>
                  <dd class="mt-0.5 text-ink-body" data-testid="key-budget">
                    {#if budget.length > 0}
                      {budget.join(' · ')}
                      <div class="text-ink-muted">{overBudgetText(key, $t)}</div>
                      {#if key.weekly_budget}
                        <div class="mt-1">
                          {$t('Next reset')}: {formatTimestamp(
                            key.weekly_budget.resets_at,
                            $locale,
                          )}
                        </div>
                        {#each [{ label: $t('Requests'), unit: key.weekly_budget.requests }, { label: $t('Tokens'), unit: key.weekly_budget.tokens }, { label: $t('Spend (USD)'), unit: key.weekly_budget.spend_usd }] as item (item.label)}
                          {#if item.unit}
                            <div class="mt-1">
                              {item.label}: {$t('{used} used, {remaining} remaining of {limit}', {
                                used: formatNumber(Number(item.unit.used.toFixed(6)), $locale),
                                remaining: formatNumber(
                                  Number(Math.max(0, item.unit.remaining).toFixed(6)),
                                  $locale,
                                ),
                                limit: formatNumber(item.unit.limit, $locale),
                              })}
                            </div>
                          {/if}
                        {/each}
                      {/if}
                    {:else}
                      {$t('None')}
                    {/if}
                  </dd>
                </div>
              </dl>
            </div>

            <div class="@min-[48rem]:col-span-2">
              <h3 class="mb-2 text-caption font-semibold text-ink-muted">
                {$t('Content and memory')}
              </h3>
              <dl class="grid grid-cols-1 gap-3 text-sm @min-[48rem]:grid-cols-2">
                <div>
                  <dt class="text-caption text-ink-muted">{$t('Request content storage')}</dt>
                  <dd class="mt-0.5 text-ink-body">
                    {key.request_content_mode === 'none'
                      ? $t('Metadata only')
                      : key.request_content_mode === 'payload'
                        ? $t('Full payload for every request')
                        : key.request_content_mode === 'session'
                          ? $t('Incremental transcript per session')
                          : $t('Inherit system setting')}
                  </dd>
                </div>
                <div>
                  <dt class="text-caption text-ink-muted">{$t('Memory')}</dt>
                  <dd class="mt-0.5 text-ink-body">
                    {memory ?? $t('Off')}
                    <!-- Jump to this key's memory (its account + default project scope) so an
                         operator can browse/curate what it has learned. Shown even when memory
                         is OFF: switching it off doesn't erase what the key already learned,
                         and the memory page resolves the scope from the key's config
                         regardless of mode. -->
                    <a class="link-inline ml-1" href={memoryHref}>{$t('Manage memory')} →</a>
                  </dd>
                </div>
              </dl>
            </div>
          </div>
        </section>

        <section class="card @min-[64rem]:col-span-4" data-testid="key-today">
          <div class="mb-3 flex items-center justify-between gap-2">
            <h2 class="section-header">{$t('Today')}</h2>
            <a class="link-inline text-sm" href={usageTabHref}>{$t('See usage')} →</a>
          </div>
          {#if data.todayUsage}
            <div class="grid grid-cols-2 gap-4">
              <div class="kpi" data-testid="today-requests">
                <div class="kpi-label">{$t('Requests')}</div>
                <div class="kpi-value">{formatCount(data.todayUsage.requests)}</div>
              </div>
              <div class="kpi" data-testid="today-errors">
                <div class="kpi-label">{$t('Errors')}</div>
                <div class="kpi-value" class:text-danger-fg={data.todayUsage.error_count > 0}>
                  {formatCount(data.todayUsage.error_count)}
                </div>
              </div>
              <div class="kpi" data-testid="today-spend">
                <div class="kpi-label">{$t('Spend')}</div>
                <div class="kpi-value">{formatUsd(data.todayUsage.cost_usd)}</div>
              </div>
              <div class="kpi" data-testid="today-tokens">
                <div class="kpi-label">{$t('Total tokens')}</div>
                <div class="kpi-value">{formatTokens(data.todayUsage.total_tokens)}</div>
              </div>
            </div>
          {:else}
            <div class="empty-state" data-testid="today-empty">
              {$t('No requests from this key today.')}
            </div>
          {/if}
        </section>
      </div>
    {:else if tab === 'usage'}
      <RangeBar
        range={data.filters.range}
        bind:start={customStart}
        bind:end={customEnd}
        active={customActive}
        max={today}
        onselect={selectRange}
        onapply={applyCustom}
        onclear={clearCustom}
      />

      {#if stats.total === 0}
        <!-- One calm message, not nine cards of "0" and "—". -->
        <div class="empty-state" data-testid="key-usage-empty">
          <p class="font-medium text-ink-body">
            {$t('This key has no requests in the selected period.')}
          </p>
          <p class="mt-1 text-ink-muted">{$t('Try a longer period to see its earlier usage.')}</p>
        </div>
      {:else}
        <div class="grid grid-cols-2 gap-3 @3xl:grid-cols-3 @min-[96rem]:grid-cols-6 lg:gap-4">
          <div class="card kpi" data-testid="stat-requests">
            <div class="kpi-label">{$t('Requests')}</div>
            <div class="kpi-value">{formatCount(stats.total)}</div>
          </div>
          <div class="card kpi" data-testid="stat-success">
            <div class="kpi-label">{$t('Success rate')}</div>
            <div class="kpi-value">
              {stats.successRate === null ? '—' : `${stats.successRate}%`}
            </div>
            <div class="kpi-delta">
              {$t('Errors: {count}', { count: formatCount(stats.errors) })}
            </div>
          </div>
          <div class="card kpi" data-testid="stat-latency">
            <div class="kpi-label">{$t('Avg latency')}</div>
            <div class="kpi-value">
              {stats.avgLatency === null ? '—' : formatDurationMs(stats.avgLatency)}
            </div>
          </div>
          <div class="card kpi">
            <div class="kpi-label">{$t('Avg TPS')}</div>
            <div data-testid="stat-avg-tps" class="kpi-value">
              {avgTps}{#if avgTps !== '—'}<span class="kpi-unit">{$t('tok/s')}</span>{/if}
            </div>
          </div>
          <div class="card kpi" data-testid="stat-spend">
            <div class="kpi-label">{$t('Spend')}</div>
            <div class="kpi-value">{formatUsd(stats.totalCost)}</div>
          </div>
          <div class="card kpi col-span-2 @3xl:col-span-1" data-testid="stat-tokens">
            <div class="kpi-label">{$t('Total tokens')}</div>
            <div class="kpi-value">{formatTokens(stats.totalTokens)}</div>
            <div class="kpi-delta flex flex-wrap gap-x-2">
              <span>{$t('Input')} {formatTokens(stats.inputTokens)}</span>
              <span>{$t('Output')} {formatTokens(stats.outputTokens)}</span>
              <span>{$t('Cached')} {formatTokens(stats.cachedTokens)}</span>
            </div>
            {#if stats.cacheHitRate !== null}
              <div class="kpi-delta">
                {$t('Hit rate: {rate}', { rate: `${stats.cacheHitRate}%` })}
              </div>
            {/if}
          </div>
        </div>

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
      {/if}
    {:else if tab === 'requests'}
      <RangeBar
        range={data.filters.range}
        bind:start={customStart}
        bind:end={customEnd}
        active={customActive}
        max={today}
        onselect={selectRange}
        onapply={applyCustom}
        onclear={clearCustom}
      />

      <section class="flex min-w-0 flex-col gap-3" data-testid="key-requests">
        <div class="flex flex-wrap items-center justify-between gap-2">
          {#if paged.total !== null}
            <p data-testid="key-requests-total" class="text-sm text-ink-muted">
              {$t('{count} in window', { count: formatNumber(paged.total, $locale) })}
            </p>
          {:else}
            <span></span>
          {/if}
          <a data-testid="view-all-requests" class="link-inline text-sm" href={viewAllRequestsHref}
            >{$t('View all requests for this key')} →</a
          >
        </div>

        {#if paged.items.length > 0}
          <RequestsTable
            items={paged.items}
            {detailHref}
            {sessionHref}
            showKey={false}
            variant="key"
          />
        {:else if !paged.loading && !paged.error}
          <div class="empty-state" data-testid="key-requests-empty">
            {$t('No requests for this key in the selected window.')}
          </div>
        {/if}

        {#if paged.loading}
          <div
            data-testid="key-requests-loading"
            class="flex items-center justify-center gap-2 py-4 text-sm text-ink-muted"
            role="status"
          >
            {$t('Loading…')}
          </div>
        {:else if paged.error}
          <div class="flex flex-col items-center gap-2 py-4 text-sm text-ink-muted">
            <p class="alert-error" data-testid="key-requests-error">
              {$t('Could not load requests.')}
            </p>
            <button type="button" class="btn-secondary" onclick={() => void loader.retry()}
              >{$t('Retry')}</button
            >
          </div>
        {/if}

        {#if !paged.done && !paged.error}
          <InfiniteSentinel watch={paged.items.length} onvisible={() => void loader.loadMore()} />
        {/if}
      </section>
    {:else}
      <KeyMemoryTab {key} />
    {/if}
  </div>
</div>
