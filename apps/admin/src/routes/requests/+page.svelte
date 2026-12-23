<script lang="ts">
  import { REQUESTS_PAGE_SIZE_MAX } from '@helm/shared';
  import { REFRESH_STORAGE } from '$lib/refresh';
  import {
    RangeBar, RefreshControl,
    Card,
    CardGrid,
    createPagedLoader,
    EmptyState,
    InfiniteSentinel,
    Page,
    Popover,
    Segmented,
    Select,
    Toolbar,
    type PagedState,
  } from '@helm/ui';
  import { untrack } from 'svelte';
  import { goto, invalidateAll } from '$app/navigation';
  import { base } from '$app/paths';
  import { listRequests, type RequestListItem } from '$lib/api/requests.js';
  import type { ApiKeyView } from '$lib/api/keys.js';
  import RecentRequests from '$lib/components/RecentRequests.svelte';
  import {
    DEFAULT_FILTERS,
    filtersToSearch,
    REQUESTS_BATCH_SIZE,
    resolveCustomDayWindow,
    resolveWindow,
    type RangeKey,
    type RequestsFilters,
    todayLocalDate,
  } from '$lib/requests-filters.js';
  import { formatNumber } from '$lib/format.js';
  import { locale, t } from '$lib/i18n';
  import { enumLabel } from '$lib/format/enum-labels.js';

  // Request debug list (docs/07 list). READ-ONLY consumer of /admin/api/* — every column is
  // a field the backend recorded; nothing is recomputed (Principle 1). The key shows by
  // display prefix only (Principle 7); `decided_by` (classification stage) stays distinct
  // from `fallback_count` (execution stage) (Principle 5).
  //
  // Filters live in the URL (the loader re-reads them). Rows are NOT paged: they load batch
  // by batch as the end marker nears the screen. Only a filter change clears existing rows.
  //
  // Layout: the time range and Refresh sit in the page header; ONE toolbar row holds the
  // key, the result switch, the search and a "More filters" popover (decision layer and
  // session), with the count on the right. On a phone the whole row collapses into one
  // "Filters" sheet.
  let { data }: { data: { filters: RequestsFilters; keys: ApiKeyView[] } } = $props();

  type StatusChoice = '' | RequestListItem['status'];
  type DecidedChoice = '' | RequestListItem['decided_by'];

  // Control state, seeded from the loaded filters and re-synced after every navigation so
  // the inputs always mirror the URL truth. Empty string = "no filter".
  let range = $state<RangeKey>(untrack(() => data.filters.range));
  let status = $state<StatusChoice>(untrack(() => data.filters.status ?? ''));
  let decidedBy = $state<DecidedChoice>(untrack(() => data.filters.decidedBy ?? ''));
  let model = $state(untrack(() => data.filters.model ?? ''));
  let keyId = $state(untrack(() => data.filters.keyId ?? ''));
  let sessionRef = $state(untrack(() => data.filters.sessionRef ?? ''));
  let customStart = $state(untrack(() => data.filters.startDate) ?? '');
  let customEnd = $state(untrack(() => data.filters.endDate) ?? '');
  let moreOpen = $state(false);
  // Future days have no data → cap the picker at the viewer's local today.
  const today = todayLocalDate();

  $effect(() => {
    const f = data.filters;
    range = f.range;
    status = f.status ?? '';
    decidedBy = f.decidedBy ?? '';
    model = f.model ?? '';
    keyId = f.keyId ?? '';
    sessionRef = f.sessionRef ?? '';
    customStart = f.startDate ?? '';
    customEnd = f.endDate ?? '';
  });

  const customActive = $derived(Boolean(data.filters.startDate && data.filters.endDate));

  // ── Rows: batch loading ───────────────────────────────────────────────────────
  let paged = $state<PagedState<RequestListItem>>({
    items: [],
    total: null,
    loading: true,
    error: false,
    done: false,
  });
  // The window is fixed when a list (re)starts, so every batch of one list shares it.
  let activeFilters: RequestsFilters = DEFAULT_FILTERS;
  let activeWindow: { start?: number; end?: number } = {};

  const loader = createPagedLoader<RequestListItem>({
    pageSize: REQUESTS_BATCH_SIZE,
    key: (r) => r.request_id,
    onChange: (s) => (paged = s),
    fetchPage: async (page, pageSize) => {
      const f = activeFilters;
      const res = await listRequests({
        page,
        pageSize,
        status: f.status,
        decidedBy: f.decidedBy,
        lane: f.lane,
        model: f.model,
        keyId: f.keyId,
        sessionRef: f.sessionRef,
        start: activeWindow.start,
        end: activeWindow.end,
      });
      return { items: res.items, total: res.total };
    },
  });

  function restart(): void {
    activeFilters = data.filters;
    const custom =
      activeFilters.startDate && activeFilters.endDate
        ? resolveCustomDayWindow(activeFilters.startDate, activeFilters.endDate)
        : null;
    activeWindow = custom ?? resolveWindow(activeFilters.range, Date.now());
    void loader.reset();
  }

  // Everything that decides WHICH rows are listed. (`trace` was the old wide-screen preview
  // pane; an old link that still carries it just shows the list.)
  const scope = $derived(filtersToSearch({ ...data.filters, trace: undefined }));
  $effect(() => {
    void scope;
    untrack(restart);
  });

  // ── Navigation ────────────────────────────────────────────────────────────────
  function currentFilters(): RequestsFilters {
    return {
      range,
      startDate: customStart || undefined,
      endDate: customEnd || undefined,
      status: status || undefined,
      decidedBy: decidedBy || undefined,
      lane: data.filters.lane,
      model: model.trim() || undefined,
      keyId: keyId || undefined,
      sessionRef: sessionRef.trim() || undefined,
    };
  }

  // Changing any filter starts a fresh list.
  function go(next: Partial<RequestsFilters> = {}): void {
    const search = filtersToSearch({ ...currentFilters(), ...next });
    void goto(search ? `?${search}` : '?', { keepFocus: true, noScroll: true });
  }

  function selectRange(next: RangeKey): void {
    range = next;
    customStart = '';
    customEnd = '';
    go();
  }
  function applyCustom(): void {
    if (!customStart || !customEnd) return;
    go();
  }
  function clearCustom(): void {
    customStart = '';
    customEnd = '';
    go();
  }

  function filterSession(ref: string): void {
    range = 'all';
    customStart = '';
    customEnd = '';
    sessionRef = ref;
    go({ range: 'all', startDate: undefined, endDate: undefined, sessionRef: ref });
  }

  function clearAll(): void {
    void goto('?', { keepFocus: true, noScroll: true });
  }

  // ── Keys and chips ────────────────────────────────────────────────────────────
  const keyOptions = $derived(
    [...data.keys].sort((a, b) => {
      if (a.disabled !== b.disabled) return a.disabled ? 1 : -1;
      return keyOptionLabel(a).localeCompare(keyOptionLabel(b));
    }),
  );

  function keyOptionLabel(key: ApiKeyView): string {
    const baseLabel = key.name ? `${key.name} / ${key.prefix}` : key.prefix;
    return key.disabled ? `${baseLabel} (${$t('revoked')})` : baseLabel;
  }

  const anyActive = $derived(
    Boolean(
      data.filters.status ||
      data.filters.decidedBy ||
      data.filters.model ||
      data.filters.keyId ||
      data.filters.sessionRef ||
      data.filters.lane ||
      customActive ||
      data.filters.range !== DEFAULT_FILTERS.range,
    ),
  );
  // What the "More filters" popover holds.
  const moreCount = $derived(
    [data.filters.decidedBy, data.filters.sessionRef].filter(Boolean).length,
  );
  // Every filter that is on, for the phone's single "Filters" button.
  const activeCount = $derived(
    [
      data.filters.keyId,
      data.filters.status,
      data.filters.model,
      data.filters.decidedBy,
      data.filters.sessionRef,
      data.filters.lane,
    ].filter(Boolean).length,
  );
  // Filters that no control in the row shows by itself get a removable chip.
  const hasChips = $derived(
    Boolean(data.filters.decidedBy || data.filters.sessionRef || data.filters.lane),
  );

  // ── Rows → detail ─────────────────────────────────────────────────────────────
  // The detail route carries the CURRENT list URL as `from`, so its Back link returns
  // here exactly as it was — the state is in the URL, not history.
  function detailHref(requestId: string): string {
    const search = filtersToSearch({ ...data.filters, trace: undefined });
    const from = `${base}/requests${search ? `?${search}` : ''}`;
    return `${base}/requests/${requestId}?from=${encodeURIComponent(from)}`;
  }

  async function refresh(): Promise<void> {
    await Promise.all([invalidateAll(), loader.refresh(REQUESTS_PAGE_SIZE_MAX)]);
  }
</script>

{#snippet decidedLegend()}
  <div data-testid="decided-by-legend" class="flex flex-col gap-2 pt-2 text-caption text-ink-body">
    <span class="flex items-start gap-2">
      <span class="badge-rules shrink-0">{$t('rules')}</span>
      {$t('Layer-1 deterministic rules chose the lane.')}
    </span>
    <span class="flex items-start gap-2">
      <span class="badge-eval shrink-0">{$t('eval')}</span>
      {$t('Layer-2 small-model evaluation chose the lane.')}
    </span>
    <span class="flex items-start gap-2">
      <span class="badge-classifier-fallback shrink-0">{$t('fallback')}</span>
      {$t('Classification failed safely and fell back to balanced.')}
    </span>
    <span class="flex items-start gap-2">
      <span class="badge-neutral shrink-0">{$t('default')}</span>
      {$t('Default (explicit passthrough or fail-open)')}
    </span>
  </div>
{/snippet}

{#snippet decidedControl(inSheet: boolean)}
  {#if inSheet}
    <Select
      data-testid="filter-decided-by"
      aria-label={$t('Decided by')}
      fullWidth
      bind:value={decidedBy}
      options={[
        { value: '', label: $t('Any decision') },
        { value: 'rules', label: $t(enumLabel('decidedBy', 'rules')) },
        { value: 'eval', label: $t(enumLabel('decidedBy', 'eval')) },
        { value: 'default', label: $t(enumLabel('decidedBy', 'default')) },
        { value: 'fallback', label: $t(enumLabel('decidedBy', 'fallback')) },
      ]}
      onchange={() => go()}
    />
  {:else}
    <!-- A popover holds a Segmented, not a Select: a Select's list opens in its own top
         layer, and a press there would count as "outside" and close this popover. -->
    <Segmented
      data-testid="filter-decided-by"
      label={$t('Decided by')}
      bind:value={decidedBy}
      options={[
        { value: '', label: $t('All'), testid: 'filter-decided-by-all' },
        {
          value: 'rules',
          label: $t(enumLabel('decidedBy', 'rules')),
          testid: 'filter-decided-by-rules',
        },
        {
          value: 'eval',
          label: $t(enumLabel('decidedBy', 'eval')),
          testid: 'filter-decided-by-eval',
        },
        {
          value: 'default',
          label: $t(enumLabel('decidedBy', 'default')),
          testid: 'filter-decided-by-default',
        },
        {
          value: 'fallback',
          label: $t(enumLabel('decidedBy', 'fallback')),
          testid: 'filter-decided-by-fallback',
        },
      ]}
      onchange={() => go()}
    />
  {/if}
{/snippet}

{#snippet sessionControl()}
  <input
    data-testid="filter-session"
    class="input"
    type="search"
    autocomplete="off"
    aria-label={$t('Session')}
    bind:value={sessionRef}
    placeholder={$t('Session reference')}
  />
{/snippet}

{#snippet chip(name: string, label: string, onclear: () => void, mono = false)}
  <span data-testid="filter-chip-{name}" class="filter-chip">
    <span class="truncate {mono ? 'font-mono' : ''}">{label}</span>
    <button
      type="button"
      data-testid="filter-chip-{name}-clear"
      class="filter-chip-remove"
      aria-label={$t('Remove filter: {name}', { name: label })}
      onclick={onclear}>&times;</button
    >
  </span>
{/snippet}

{#snippet filters(inSheet: boolean)}
  <!-- Selects and the result switch apply on change; the text boxes apply on Enter or the
       search button. `contents` lets the controls sit directly in the toolbar row. -->
  <form
    class="contents"
    onsubmit={(e) => {
      e.preventDefault();
      go();
    }}
  >
    <Select
      data-testid="filter-key"
      aria-label={$t('API Key')}
      fullWidth={inSheet}
      bind:value={keyId}
      options={[
        { value: '', label: $t('All keys') },
        ...keyOptions.map((key) => ({ value: key.key_id, label: keyOptionLabel(key) })),
      ]}
      onchange={() => go()}
    />

    <Segmented
      data-testid="filter-status"
      label={$t('Result')}
      bind:value={status}
      options={[
        { value: '', label: $t('All'), testid: 'filter-status-all' },
        { value: 'ok', label: $t('Succeeded'), testid: 'filter-status-ok' },
        { value: 'error', label: $t('Failures'), testid: 'filter-status-error' },
      ]}
      onchange={() => go()}
    />

    <div data-slot="search" class="relative min-w-48 {inSheet ? 'w-full' : 'max-w-sm flex-1'}">
      <input
        data-testid="filter-model"
        class="input pr-11"
        type="search"
        autocomplete="off"
        aria-label={$t('Requested model / lane')}
        bind:value={model}
        placeholder={$t('Model or lane')}
      />
      <button
        type="submit"
        data-testid="filter-search"
        class="btn-icon absolute right-0 top-1/2 -translate-y-1/2"
        aria-label={$t('Search')}
      >
        <svg
          class="h-4 w-4"
          fill="none"
          viewBox="0 0 24 24"
          stroke-width="1.8"
          stroke="currentColor"
          aria-hidden="true"
        >
          <path
            stroke-linecap="round"
            stroke-linejoin="round"
            d="m21 21-5.197-5.197m0 0A7.5 7.5 0 1 0 5.196 5.196a7.5 7.5 0 0 0 10.607 10.607Z"
          />
        </svg>
      </button>
    </div>

    {#if inSheet}
      <div class="field">
        <span class="field-label">{$t('Decided by')}</span>
        {@render decidedControl(true)}
        {@render decidedLegend()}
      </div>
      <div class="field">
        <span class="field-label">{$t('Session')}</span>
        {@render sessionControl()}
      </div>
      <button type="submit" class="btn-primary">{$t('Apply')}</button>
    {/if}
  </form>

  {#if !inSheet}
    <Popover
      bind:open={moreOpen}
      label={$t('More filters')}
      placement="bottom-start"
      class="w-96 p-4"
    >
      {#snippet trigger(props)}
        <button type="button" {...props} data-testid="more-filters" class="btn-secondary">
          {$t('More filters')}
          {#if moreCount > 0}<span class="badge-neutral tabular-nums">{moreCount}</span>{/if}
        </button>
      {/snippet}
      <form
        class="flex flex-col gap-4"
        onsubmit={(e) => {
          e.preventDefault();
          moreOpen = false;
          go();
        }}
      >
        <div class="field">
          <span class="field-label">{$t('Decided by')}</span>
          {@render decidedControl(false)}
          {@render decidedLegend()}
        </div>
        <div class="field">
          <span class="field-label">{$t('Session')}</span>
          {@render sessionControl()}
        </div>
        <button type="submit" class="btn-primary">{$t('Apply')}</button>
      </form>
    </Popover>
  {/if}
{/snippet}

{#snippet total()}
  <!-- The count is the card's heading: the toolbar row is the card header. -->
  <h2 data-testid="requests-total" class="text-body font-semibold tabular-nums text-ink">
    {paged.total !== null
      ? $t('{total} requests', { total: formatNumber(paged.total, $locale) })
      : $t('Requests')}
  </h2>
  {#if anyActive}
    <button type="button" data-testid="filter-reset" class="link-inline" onclick={clearAll}
      >{$t('Clear filters')}</button
    >
  {/if}
{/snippet}

<!-- Canvas + two cards: the filters (one toolbar row, then the chips of the filters it does not
     show), and the list. The list card owns its edges; its rows load as the end marker nears
     the screen. -->
<Page
  title={$t('Requests')}
  description={$t(
    'Routing trail for each request — classification layer, lane, served model, fallbacks, cost and errors. Keys are shown by prefix only.',
  )}
  testid="requests"
  canvas
>
  {#snippet secondary()}
    <RangeBar
      {range}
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
        <RefreshControl
          {...REFRESH_STORAGE}
          onRefresh={refresh}
          onAutoRefresh={() => loader.refresh(REQUESTS_PAGE_SIZE_MAX)}
        />
      {/snippet}
    </RangeBar>
  {/snippet}

  <CardGrid testid="requests-grid">
    <Card padding="none" testid="requests-list-card">
      <div
        class="flex flex-col gap-3 px-[var(--space-card)] py-3 {paged.items.length > 0
          ? 'border-b border-border-hair'
          : ''}"
        data-testid="requests-filters-card"
      >
        <Toolbar
          start={filters}
          end={total}
          {activeCount}
          filtersLabel={$t('Filters')}
          closeLabel={$t('Close')}
          testid="requests-toolbar"
        />

        {#if hasChips}
          <div class="flex flex-wrap items-center gap-2" data-testid="active-filters">
            {#if data.filters.decidedBy}
              {@render chip('decided-by', $t(enumLabel('decidedBy', data.filters.decidedBy)), () =>
                go({ decidedBy: undefined }),
              )}
            {/if}
            {#if data.filters.lane}
              <span data-testid="lane-filter-chip" class="filter-chip">
                <span class="text-ink-muted">{$t('Lane')}:</span>
                <span class="truncate font-medium">{data.filters.lane}</span>
                <button
                  type="button"
                  data-testid="lane-filter-clear"
                  class="filter-chip-remove"
                  aria-label={$t('Clear')}
                  onclick={() => go({ lane: undefined })}>&times;</button
                >
              </span>
            {/if}
            {#if data.filters.sessionRef}
              <span data-testid="session-filter-chip" class="filter-chip">
                <span class="text-ink-muted">{$t('Session')}:</span>
                <span class="truncate font-mono font-medium">{data.filters.sessionRef}</span>
                <button
                  type="button"
                  data-testid="session-filter-clear"
                  class="filter-chip-remove"
                  aria-label={$t('Clear')}
                  onclick={() => go({ sessionRef: undefined })}>&times;</button
                >
              </span>
            {/if}
          </div>
        {/if}
      </div>

      {#if paged.items.length > 0}
        <RecentRequests
          items={paged.items}
          {detailHref}
          onKeyFilter={(id) => go({ keyId: id })}
          onSessionFilter={filterSession}
          detailed
        />
      {:else if !paged.loading && !paged.error}
        <div class="px-[var(--space-card)] pb-4">
          <EmptyState
            testid="requests-empty"
            title={$t('No requests match these filters.')}
            description={$t('Try widening the date range or clearing filters.')}
          />
        </div>
      {/if}

      {#if paged.loading}
        <div
          data-testid="requests-loading"
          class="flex items-center justify-center gap-2 py-4 text-body text-ink-muted"
          role="status"
        >
          <svg class="h-4 w-4 animate-spin" fill="none" viewBox="0 0 24 24" aria-hidden="true">
            <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"
            ></circle>
            <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 0 1 8-8v4a4 4 0 0 0-4 4H4Z"
            ></path>
          </svg>
          {$t('Loading…')}
        </div>
      {:else if paged.error}
        <div class="flex flex-col items-center gap-2 py-4 text-body text-ink-muted">
          <p class="alert-error" data-testid="requests-error">{$t('Could not load requests.')}</p>
          <button
            type="button"
            data-testid="requests-retry"
            class="btn-secondary"
            onclick={() => void loader.retry()}>{$t('Retry')}</button
          >
        </div>
      {/if}

      {#if !paged.done && !paged.error}
        <InfiniteSentinel watch={paged.items.length} onvisible={() => void loader.loadMore()} />
      {/if}
    </Card>
  </CardGrid>
</Page>
