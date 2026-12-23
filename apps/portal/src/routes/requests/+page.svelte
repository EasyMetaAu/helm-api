<script lang="ts">
  import { REQUESTS_PAGE_SIZE_MAX } from "@helm/shared";
  import { REFRESH_STORAGE } from "$lib/refresh";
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
  } from "@helm/ui";
  import { base } from "$app/paths";
  import { goto } from "$app/navigation";
  import { page as pageStore } from "$app/stores";
  import { enumLabel } from "$lib/format/enum-labels";
  import { formatNumber } from "$lib/format";
  import { locale, t } from "$lib/i18n";
  import { ApiError } from "$lib/api/client";
  import { isNetworkFailure, NETWORK_ERROR_MESSAGE } from "$lib/network-error";
  import {
    getMe,
    getRequestByTrace,
    getRequests,
    type DecidedBy,
    type PortalRequestRow,
  } from "$lib/api/portal";
  import PortalRequestRows from "$lib/components/PortalRequestRows.svelte";
  import {
    DEFAULT_FILTERS,
    filtersToSearch,
    parseFilters,
    REQUESTS_BATCH_SIZE,
    requestDetailHref,
    resolveCustomDayWindow,
    resolveWindow,
    todayLocalDate,
    type RangeKey,
    type RequestsFilters,
  } from "$lib/requests-filters";

  // The key holder's request list. Filters live in the URL; rows are NOT paged: they load
  // batch by batch as the end marker nears the screen and start over only when a filter changes.
  //
  // Layout (the same as the admin list): the time range and Refresh sit in the page header;
  // ONE toolbar row holds the lane, the result switch, the search and a "More filters"
  // popover (decision layer and session), with the count and "Open by trace ID" on the
  // right. On a phone the whole row collapses into one "Filters" sheet.
  let range = $state<RangeKey>(DEFAULT_FILTERS.range);
  let status = $state<"" | "ok" | "error">("");
  let model = $state("");
  let lane = $state("");
  let decidedBy = $state<DecidedBy | "">("");
  let session = $state("");
  let customStart = $state("");
  let customEnd = $state("");
  let allowedLanes = $state<string[] | null>(null);
  let trace = $state("");
  let findingTrace = $state(false);
  let traceError = $state("");
  let moreOpen = $state(false);
  let traceOpen = $state(false);
  let activeFilters = $state<RequestsFilters>(DEFAULT_FILTERS);
  let errorText = $state("");

  const today = todayLocalDate();
  const customActive = $derived(Boolean(activeFilters.startDate && activeFilters.endDate));

  // ── Rows: batch loading ───────────────────────────────────────────────────────
  let paged = $state<PagedState<PortalRequestRow>>({
    items: [],
    total: null,
    loading: true,
    error: false,
    done: false,
  });
  // The window is fixed when a list (re)starts, so every batch of one list shares it.
  let loadFilters: RequestsFilters = DEFAULT_FILTERS;
  let loadWindow: { start?: number; end?: number } = {};

  const loader = createPagedLoader<PortalRequestRow>({
    pageSize: REQUESTS_BATCH_SIZE,
    key: (r) => r.request_id,
    onChange: (s) => (paged = s),
    fetchPage: async (page, pageSize, signal) => {
      const f = loadFilters;
      try {
        const r = await getRequests({
          page,
          pageSize,
          start: loadWindow.start,
          end: loadWindow.end,
          status: f.status,
          model: f.model,
          lane: f.lane,
          decided_by: f.decidedBy,
          session: f.session,
        });
        if (!signal.aborted) errorText = "";
        return { items: r.items, total: r.total };
      } catch (e) {
        if (signal.aborted) throw e;
        const code = e instanceof ApiError ? e.code : undefined;
        errorText =
          code === "invalid_session"
            ? $t("Session names and IDs must be 256 characters or fewer.")
            : code === "session_filter_too_broad"
              ? $t("This name matches too many sessions. Enter the session ID.")
              : isNetworkFailure(e)
                ? $t(NETWORK_ERROR_MESSAGE)
                : $t("Could not load requests.");
        throw e;
      }
    },
  });

  function restart(filters: RequestsFilters): void {
    loadFilters = filters;
    const custom =
      filters.startDate && filters.endDate
        ? resolveCustomDayWindow(filters.startDate, filters.endDate)
        : null;
    loadWindow = custom ?? resolveWindow(filters.range, Date.now());
    void loader.reset();
  }

  $effect(() => {
    let active = true;
    void getMe().then(
      (me) => {
        if (active) allowedLanes = me.allowed_lanes ?? null;
      },
      () => {
        if (active) allowedLanes = null;
      },
    );
    return () => {
      active = false;
    };
  });

  // The URL is the truth: every control mirrors it, and a change of what is LISTED starts
  // a fresh list. (`trace` was the old wide-screen preview pane; an old link that still
  // carries it just shows the list.)
  let lastScope: string | null = null;
  $effect(() => {
    const filters = parseFilters($pageStore.url.searchParams);
    activeFilters = filters;
    range = filters.range;
    status = filters.status ?? "";
    model = filters.model ?? "";
    lane = filters.lane ?? "";
    decidedBy = filters.decidedBy ?? "";
    session = filters.session ?? "";
    customStart = filters.startDate ?? "";
    customEnd = filters.endDate ?? "";
    const scope = filtersToSearch({ ...filters, trace: undefined });
    if (scope !== lastScope) {
      lastScope = scope;
      restart(filters);
    }
  });

  // ── Navigation ────────────────────────────────────────────────────────────────
  function currentFilters(): RequestsFilters {
    return {
      range,
      startDate: customStart || undefined,
      endDate: customEnd || undefined,
      status: status || undefined,
      model: model.trim() || undefined,
      lane: lane.trim() || undefined,
      decidedBy: decidedBy || undefined,
      session: session.trim() || undefined,
    };
  }

  // Changing any filter starts a fresh list.
  function go(next: Partial<RequestsFilters> = {}): void {
    const search = filtersToSearch({ ...currentFilters(), ...next });
    void goto(search ? `?${search}` : "?", { keepFocus: true, noScroll: true });
  }

  function selectRange(next: RangeKey): void {
    range = next;
    customStart = "";
    customEnd = "";
    go();
  }
  function applyCustom(): void {
    if (!customStart || !customEnd) return;
    go();
  }
  function clearCustom(): void {
    customStart = "";
    customEnd = "";
    go();
  }
  function clearAll(): void {
    void goto("?", { keepFocus: true, noScroll: true });
  }

  const anyActive = $derived(
    Boolean(
      activeFilters.status ||
        activeFilters.decidedBy ||
        activeFilters.model ||
        activeFilters.lane ||
        activeFilters.session ||
        customActive ||
        activeFilters.range !== DEFAULT_FILTERS.range,
    ),
  );
  // What the "More filters" popover holds.
  const moreCount = $derived(
    [activeFilters.decidedBy, activeFilters.session].filter(Boolean).length,
  );
  // Every filter that is on, for the phone's single "Filters" button.
  const activeCount = $derived(
    [
      activeFilters.lane,
      activeFilters.status,
      activeFilters.model,
      activeFilters.decidedBy,
      activeFilters.session,
    ].filter(Boolean).length,
  );
  // Filters that no control in the row shows by itself get a removable chip.
  const hasChips = $derived(Boolean(activeFilters.decidedBy || activeFilters.session));

  // ── Rows → detail ─────────────────────────────────────────────────────────────
  // The detail route carries the CURRENT list URL as `from`, so Back returns here exactly
  // as it was.
  function detailHref(requestId: string): string {
    const listPath = `${base}/requests`;
    const search = filtersToSearch({ ...activeFilters, trace: undefined });
    return requestDetailHref(listPath, requestId, listPath + (search ? `?${search}` : ""));
  }

  async function findByTrace(): Promise<void> {
    if (!trace || findingTrace) return;
    findingTrace = true;
    traceError = "";
    try {
      const result = await getRequestByTrace(trace);
      traceOpen = false;
      await goto(detailHref(result.data.request_id));
    } catch (e) {
      const code = e instanceof ApiError ? e.status : undefined;
      traceError =
        code === 404
          ? $t("No request found for this trace ID.")
          : code === 409
            ? $t("More than one request has this trace ID. Open the request from the list.")
            : isNetworkFailure(e)
              ? $t(NETWORK_ERROR_MESSAGE)
              : $t("Could not look up this trace ID.");
    } finally {
      findingTrace = false;
    }
  }

  async function refresh(): Promise<void> {
    await loader.refresh(REQUESTS_PAGE_SIZE_MAX);
  }
</script>

{#snippet decidedLegend()}
  <div data-testid="decided-by-legend" class="flex flex-col gap-2 pt-2 text-caption text-ink-body">
    <span class="flex items-start gap-2">
      <span class="badge-rules shrink-0">{$t("rules")}</span>
      {$t("Layer-1 deterministic rules chose the lane.")}
    </span>
    <span class="flex items-start gap-2">
      <span class="badge-eval shrink-0">{$t("eval")}</span>
      {$t("Layer-2 small-model evaluation chose the lane.")}
    </span>
    <span class="flex items-start gap-2">
      <span class="badge-classifier-fallback shrink-0">{$t("fallback")}</span>
      {$t("Classification failed safely and fell back to balanced.")}
    </span>
    <span class="flex items-start gap-2">
      <span class="badge-neutral shrink-0">{$t("default")}</span>
      {$t("Default (explicit passthrough or fail-open)")}
    </span>
  </div>
{/snippet}

{#snippet decidedControl(inSheet: boolean)}
  {#if inSheet}
    <Select
      data-testid="filter-decided-by"
      aria-label={$t("Decided by")}
      fullWidth
      bind:value={decidedBy}
      options={[
        { value: "", label: $t("Any decision") },
        { value: "rules", label: $t(enumLabel("decidedBy", "rules")) },
        { value: "eval", label: $t(enumLabel("decidedBy", "eval")) },
        { value: "default", label: $t(enumLabel("decidedBy", "default")) },
        { value: "fallback", label: $t(enumLabel("decidedBy", "fallback")) },
      ]}
      onchange={() => go()}
    />
  {:else}
    <!-- A popover holds a Segmented, not a Select: a Select's list opens in its own top
         layer, and a press there would count as "outside" and close this popover. -->
    <Segmented
      data-testid="filter-decided-by"
      label={$t("Decided by")}
      bind:value={decidedBy}
      options={[
        { value: "", label: $t("All"), testid: "filter-decided-by-all" },
        {
          value: "rules",
          label: $t(enumLabel("decidedBy", "rules")),
          testid: "filter-decided-by-rules",
        },
        {
          value: "eval",
          label: $t(enumLabel("decidedBy", "eval")),
          testid: "filter-decided-by-eval",
        },
        {
          value: "default",
          label: $t(enumLabel("decidedBy", "default")),
          testid: "filter-decided-by-default",
        },
        {
          value: "fallback",
          label: $t(enumLabel("decidedBy", "fallback")),
          testid: "filter-decided-by-fallback",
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
    aria-label={$t("Session")}
    bind:value={session}
    maxlength={256}
    placeholder={$t("Session name or ID")}
  />
{/snippet}

{#snippet laneControl(inSheet: boolean)}
  {#if allowedLanes === null}
    <input
      data-testid="filter-lane"
      class="input {inSheet ? 'w-full' : 'w-40'}"
      type="search"
      autocomplete="off"
      aria-label={$t("Lane")}
      placeholder={$t("Lane")}
      bind:value={lane}
    />
  {:else}
    <Select
      data-testid="filter-lane"
      aria-label={$t("Lane")}
      fullWidth={inSheet}
      bind:value={lane}
      options={[
        { value: "", label: $t("All lanes") },
        ...allowedLanes.map((option) => ({ value: option, label: option })),
      ]}
      onchange={() => go()}
    />
  {/if}
{/snippet}

{#snippet chip(name: string, label: string, onclear: () => void, mono = false)}
  <span data-testid="filter-chip-{name}" class="filter-chip">
    <span class="truncate {mono ? 'font-mono' : ''}">{label}</span>
    <button
      type="button"
      data-testid="filter-chip-{name}-clear"
      class="filter-chip-remove"
      aria-label={$t("Remove filter: {name}", { name: label })}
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
    {@render laneControl(inSheet)}

    <Segmented
      data-testid="filter-status"
      label={$t("Result")}
      bind:value={status}
      options={[
        { value: "", label: $t("All"), testid: "filter-status-all" },
        { value: "ok", label: $t("Succeeded"), testid: "filter-status-ok" },
        { value: "error", label: $t("Failures"), testid: "filter-status-error" },
      ]}
      onchange={() => go()}
    />

    <div data-slot="search" class="relative min-w-48 {inSheet ? 'w-full' : 'max-w-sm flex-1'}">
      <input
        data-testid="filter-model"
        class="input pr-11"
        type="search"
        autocomplete="off"
        aria-label={$t("Model or lane")}
        bind:value={model}
        placeholder={$t("Model or lane")}
      />
      <button
        type="submit"
        data-testid="filter-search"
        class="btn-icon absolute right-0 top-1/2 -translate-y-1/2"
        aria-label={$t("Search")}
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
        <span class="field-label">{$t("Decided by")}</span>
        {@render decidedControl(true)}
        {@render decidedLegend()}
      </div>
      <div class="field">
        <span class="field-label">{$t("Session")}</span>
        {@render sessionControl()}
      </div>
      <button type="submit" class="btn-primary">{$t("Apply")}</button>
    {/if}
  </form>

  {#if !inSheet}
    <Popover
      bind:open={moreOpen}
      label={$t("More filters")}
      placement="bottom-start"
      class="w-96 p-4"
    >
      {#snippet trigger(props)}
        <button type="button" {...props} data-testid="more-filters" class="btn-secondary">
          {$t("More filters")}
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
          <span class="field-label">{$t("Decided by")}</span>
          {@render decidedControl(false)}
          {@render decidedLegend()}
        </div>
        <div class="field">
          <span class="field-label">{$t("Session")}</span>
          {@render sessionControl()}
        </div>
        <button type="submit" class="btn-primary">{$t("Apply")}</button>
      </form>
    </Popover>
  {/if}
{/snippet}

{#snippet total()}
  {#if paged.total !== null}
    <span data-testid="requests-total" class="tabular-nums">
      {$t("{total} requests", { total: formatNumber(paged.total, $locale) })}
    </span>
  {/if}
  {#if anyActive}
    <button type="button" data-testid="filter-reset" class="link-inline" onclick={clearAll}
      >{$t("Clear filters")}</button
    >
  {/if}
  <!-- Open one request by its trace ID (kept from the previous list). -->
  <Popover
    bind:open={traceOpen}
    label={$t("Find by trace ID")}
    placement="bottom-end"
    class="w-96 p-4"
  >
    {#snippet trigger(props)}
      <button type="button" {...props} data-testid="open-by-trace" class="btn-secondary">
        {$t("Open by trace ID")}
      </button>
    {/snippet}
    <form
      class="flex flex-col gap-3"
      onsubmit={(e) => {
        e.preventDefault();
        void findByTrace();
      }}
    >
      <div class="flex items-center gap-2">
        <input
          data-testid="filter-trace"
          class="input min-w-0 flex-1"
          type="search"
          autocomplete="off"
          aria-label={$t("Find by trace ID")}
          placeholder={$t("Open by trace ID")}
          bind:value={trace}
          disabled={findingTrace}
        />
        <button
          type="submit"
          data-testid="find-by-trace"
          class="btn-secondary"
          disabled={!trace || findingTrace}
        >
          {findingTrace ? $t("Loading…") : $t("Find")}
        </button>
      </div>
      {#if traceError}
        <p class="alert-error" role="alert">{traceError}</p>
      {/if}
    </form>
  </Popover>
{/snippet}

<Page
  title={$t("Requests")}
  description={$t("Your requests, filtered by time, status, model, or lane.")}
  testid="requests"
  canvas
>
  {#snippet secondary()}
    <RangeBar
      {range}
      variant="segmented"
      bind:start={customStart}
      bind:end={customEnd}
      active={customActive}
      max={today}
      onselect={selectRange}
      onapply={applyCustom}
      onclear={clearCustom}
    >
      {#snippet trailing()}
        <RefreshControl {...REFRESH_STORAGE} onRefresh={refresh} />
      {/snippet}
    </RangeBar>
  {/snippet}

  <!-- One list card: the toolbar is its head, the rows own the card's edges and load as the end
       marker nears the screen. -->
  <CardGrid>
    <Card padding="none" testid="requests-card">
      <div class="flex flex-col gap-3 px-[var(--space-card)] py-4">
        <Toolbar
          start={filters}
          end={total}
          {activeCount}
          filtersLabel={$t("Filters")}
          closeLabel={$t("Close")}
          testid="requests-toolbar"
        />

        {#if hasChips}
          <div class="flex flex-wrap items-center gap-2" data-testid="active-filters">
            {#if activeFilters.decidedBy}
              {@render chip(
                "decided-by",
                $t(enumLabel("decidedBy", activeFilters.decidedBy)),
                () => go({ decidedBy: undefined }),
              )}
            {/if}
            {#if activeFilters.session}
              {@render chip("session", activeFilters.session, () => go({ session: undefined }), true)}
            {/if}
          </div>
        {/if}
      </div>

      {#if paged.items.length > 0}
        <PortalRequestRows items={paged.items} {detailHref} detailed />
      {:else if !paged.loading && !paged.error}
        <div class="border-t border-border-hair px-[var(--space-card)] py-6">
          <EmptyState
            testid="requests-empty"
            title={$t("No requests match these filters.")}
            description={$t("Try widening the date range or clearing filters.")}
          />
        </div>
      {/if}

      {#if paged.loading}
        <div
          data-testid="requests-loading"
          class="flex items-center justify-center gap-2 border-t border-border-hair py-4 text-body text-ink-muted"
          role="status"
        >
          <svg class="h-4 w-4 animate-spin" fill="none" viewBox="0 0 24 24" aria-hidden="true">
            <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"
            ></circle>
            <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 0 1 8-8v4a4 4 0 0 0-4 4H4Z"
            ></path>
          </svg>
          {$t("Loading…")}
        </div>
      {:else if paged.error}
        <div
          class="flex flex-col items-center gap-2 border-t border-border-hair py-4 text-body text-ink-muted"
        >
          <p class="alert-error" data-testid="requests-error">
            {errorText || $t("Could not load requests.")}
          </p>
          <button
            type="button"
            data-testid="requests-retry"
            class="btn-secondary"
            onclick={() => void loader.retry()}>{$t("Retry")}</button
          >
        </div>
      {/if}

      {#if !paged.done && !paged.error}
        <InfiniteSentinel watch={paged.items.length} onvisible={() => void loader.loadMore()} />
      {/if}
    </Card>
  </CardGrid>
</Page>
