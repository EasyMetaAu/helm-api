<script lang="ts">
  import {
    createPagedLoader,
    InfiniteSentinel,
    PageHeader,
    Popover,
    Segmented,
    Select,
    Sheet,
    type PagedState,
  } from '@helm/ui';
  import { untrack } from 'svelte';
  import { goto, invalidateAll } from '$app/navigation';
  import { base } from '$app/paths';
  import { listRequests, type RequestListItem } from '$lib/api/requests.js';
  import type { ApiKeyView } from '$lib/api/keys.js';
  import RangeBar from '$lib/components/RangeBar.svelte';
  import RefreshControl from '$lib/components/RefreshControl.svelte';
  import RequestPreview from '$lib/components/RequestPreview.svelte';
  import RequestsTable from '$lib/components/RequestsTable.svelte';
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
  // by batch as the end marker nears the screen, and start over when the filters change or
  // on refresh. On a very wide screen a row opens in a pane beside the list (`?trace=`).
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
  let infoOpen = $state(false);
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

  // Everything except the open preview decides WHICH rows are listed; opening or closing
  // the preview must not reload them.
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

  // Changing any filter starts a fresh list (and closes the preview).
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

  const activeKeyLabel = $derived.by(() => {
    const id = data.filters.keyId;
    if (!id) return '';
    const key = data.keys.find((k) => k.key_id === id);
    return key ? key.name || key.prefix : id;
  });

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
  const moreCount = $derived(
    [data.filters.keyId, data.filters.decidedBy, data.filters.sessionRef].filter(Boolean).length,
  );

  // ── Rows → detail, or the wide-screen preview ─────────────────────────────────
  // The detail route carries the CURRENT list URL as `from`, so its Back link returns
  // here exactly as it was — the state is in the URL, not history.
  function detailHref(requestId: string): string {
    const search = filtersToSearch({ ...data.filters, trace: undefined });
    const from = `${base}/requests${search ? `?${search}` : ''}`;
    return `${base}/requests/${requestId}?from=${encodeURIComponent(from)}`;
  }

  // The list is 140rem wide or more → list + pane. Measured on the list, not the viewport,
  // because the sidebar takes width too.
  const XL_PX = 140 * 16;
  let wrap = $state<HTMLElement | null>(null);
  let wrapWidth = $state(0);
  $effect(() => {
    const el = wrap;
    if (!el) return;
    wrapWidth = el.clientWidth;
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => (wrapWidth = el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  });
  const xl = $derived(wrapWidth >= XL_PX);
  const trace = $derived(data.filters.trace);

  function openPreview(item: RequestListItem): void {
    const search = filtersToSearch({ ...data.filters, trace: item.request_id });
    void goto(`?${search}`, { keepFocus: true, noScroll: true });
  }
  function closePreview(): void {
    const search = filtersToSearch({ ...data.filters, trace: undefined });
    void goto(search ? `?${search}` : '?', { keepFocus: true, noScroll: true });
  }
  const previewFullHref = $derived(trace ? detailHref(trace) : '');

  async function refresh(): Promise<void> {
    await Promise.all([invalidateAll(), loader.reset()]);
  }
</script>

{#snippet keyFilter()}
  <Select
    data-testid="filter-key"
    aria-label={$t('API Key')}
    bind:value={keyId}
    options={[
      { value: '', label: $t('All keys') },
      ...keyOptions.map((key) => ({ value: key.key_id, label: keyOptionLabel(key) })),
    ]}
    onchange={() => go()}
  />
{/snippet}

{#snippet decidedFilter()}
  <Select
    data-testid="filter-decided-by"
    aria-label={$t('Decided by')}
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

<section class="page">
  <PageHeader
    title={$t('Requests')}
    description={$t(
      'Routing trail for each request — classification layer, lane, served model, fallbacks, cost and errors. Keys are shown by prefix only.',
    )}
  >
    {#snippet secondary()}
      <RefreshControl onRefresh={refresh} />
    {/snippet}
  </PageHeader>

  <!-- Toolbar: time window, then one row of filters. Selects and the result switch apply
       on change; the text boxes apply on Enter or the search button. -->
  <div class="flex flex-col gap-3">
    <RangeBar
      {range}
      bind:start={customStart}
      bind:end={customEnd}
      active={customActive}
      max={today}
      onselect={selectRange}
      onapply={applyCustom}
      onclear={clearCustom}
    />

    <form
      class="flex flex-wrap items-center gap-2"
      onsubmit={(e) => {
        e.preventDefault();
        go();
      }}
    >
      <div class="max-md:hidden">{@render keyFilter()}</div>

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

      <div class="flex items-center gap-1 max-md:hidden">
        {@render decidedFilter()}
        <Popover bind:open={infoOpen} label={$t('What does "Decided by" mean?')} class="w-80 p-3">
          {#snippet trigger(props)}
            <button
              type="button"
              {...props}
              data-testid="decided-by-info"
              class="btn-icon"
              aria-label={$t('What does "Decided by" mean?')}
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
                  d="m11.25 11.25.041-.02a.75.75 0 0 1 1.063.852l-.708 2.836a.75.75 0 0 0 1.063.853l.041-.021M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-3.75h.008v.008H12V8.25Z"
                />
              </svg>
            </button>
          {/snippet}
          <div data-testid="decided-by-legend" class="flex flex-col gap-2 text-xs text-ink-body">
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
        </Popover>
      </div>

      <div class="relative min-w-48 flex-1 md:max-w-sm">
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

      <input
        data-testid="filter-session"
        class="input w-44 max-md:hidden"
        type="search"
        autocomplete="off"
        aria-label={$t('Session')}
        bind:value={sessionRef}
        placeholder={$t('Session reference')}
      />

      <button
        type="button"
        data-testid="more-filters"
        class="btn-secondary md:hidden"
        onclick={() => (moreOpen = true)}
      >
        {$t('More filters')}{moreCount > 0 ? ` (${moreCount})` : ''}
      </button>
    </form>

    {#if anyActive}
      <div class="flex flex-wrap items-center gap-2" data-testid="active-filters">
        {#if data.filters.status}
          {@render chip('status', $t(enumLabel('status', data.filters.status)), () =>
            go({ status: undefined }),
          )}
        {/if}
        {#if data.filters.keyId}
          {@render chip('key', activeKeyLabel, () => go({ keyId: undefined }))}
        {/if}
        {#if data.filters.decidedBy}
          {@render chip('decided-by', $t(enumLabel('decidedBy', data.filters.decidedBy)), () =>
            go({ decidedBy: undefined }),
          )}
        {/if}
        {#if data.filters.model}
          {@render chip('model', data.filters.model, () => go({ model: undefined }), true)}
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
        <button
          type="button"
          data-testid="filter-reset"
          class="link-inline text-sm"
          onclick={clearAll}>{$t('Clear filters')}</button
        >
      </div>
    {/if}
  </div>

  {#if moreOpen}
    <Sheet label={$t('More filters')} closeLabel={$t('Close')} onclose={() => (moreOpen = false)}>
      <form
        class="flex flex-col gap-4 pb-2"
        onsubmit={(e) => {
          e.preventDefault();
          moreOpen = false;
          go();
        }}
      >
        <div class="field">
          <span class="field-label">{$t('API Key')}</span>
          {@render keyFilter()}
        </div>
        <div class="field">
          <span class="field-label">{$t('Decided by')}</span>
          {@render decidedFilter()}
        </div>
        <label class="field">
          <span class="field-label">{$t('Session')}</span>
          <input
            data-testid="filter-session"
            class="input"
            type="search"
            autocomplete="off"
            bind:value={sessionRef}
            placeholder={$t('Session reference')}
          />
        </label>
        <button type="submit" class="btn-primary">{$t('Apply')}</button>
      </form>
    </Sheet>
  {/if}

  <div
    bind:this={wrap}
    class="grid gap-4"
    style:grid-template-columns={xl ? 'minmax(0, 55fr) minmax(0, 45fr)' : undefined}
  >
    <div class="flex min-w-0 flex-col gap-3">
      {#if paged.total !== null}
        <p data-testid="requests-total" class="text-sm text-ink-muted">
          {$t('{total} requests', { total: formatNumber(paged.total, $locale) })}
        </p>
      {/if}

      {#if paged.items.length > 0}
        <RequestsTable
          items={paged.items}
          {detailHref}
          onKeyFilter={(id) => go({ keyId: id })}
          onSessionFilter={filterSession}
          onSelect={xl ? openPreview : undefined}
          selectedId={xl ? (trace ?? null) : undefined}
          variant="full"
        />
      {:else if !paged.loading && !paged.error}
        <div data-testid="requests-empty" class="empty-state">
          <p class="font-medium text-ink-body">{$t('No requests match these filters.')}</p>
          <p class="mt-1 text-ink-muted">
            {$t('Try widening the date range or clearing filters.')}
          </p>
        </div>
      {/if}

      {#if paged.loading}
        <div
          data-testid="requests-loading"
          class="flex items-center justify-center gap-2 py-4 text-sm text-ink-muted"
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
        <div class="flex flex-col items-center gap-2 py-4 text-sm text-ink-muted">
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
    </div>

    {#if xl}
      <div class="min-w-0">
        {#if trace}
          {#key trace}
            <RequestPreview requestId={trace} fullHref={previewFullHref} onclose={closePreview} />
          {/key}
        {:else}
          <div class="empty-state sticky top-4" data-testid="preview-empty">
            {$t('Select a request to preview it here.')}
          </div>
        {/if}
      </div>
    {/if}
  </div>
</section>
