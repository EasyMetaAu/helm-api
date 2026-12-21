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
  import RangeBar from "$lib/components/RangeBar.svelte";
  import RefreshControl from "$lib/components/RefreshControl.svelte";
  import RequestPreview from "$lib/components/RequestPreview.svelte";
  import RequestsTable from "$lib/components/RequestsTable.svelte";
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
  // batch by batch as the end marker nears the screen and start over when a filter changes
  // or on refresh. On a very wide screen a row opens in a pane beside the list (`?trace=`).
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
  let infoOpen = $state(false);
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
    fetchPage: async (page, pageSize) => {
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
        errorText = "";
        return { items: r.items, total: r.total };
      } catch (e) {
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
        if (active) allowedLanes = me.allowed_lanes;
      },
      () => {
        if (active) allowedLanes = null;
      },
    );
    return () => {
      active = false;
    };
  });

  // The URL is the truth: every control mirrors it, and a change of what is LISTED (anything
  // but the open preview) starts a fresh list.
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

  // Changing any filter starts a fresh list (and closes the preview).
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
  const moreCount = $derived(
    [activeFilters.decidedBy, activeFilters.session, activeFilters.lane].filter(Boolean).length,
  );

  // ── Rows → detail, or the wide-screen preview ─────────────────────────────────
  // The detail route carries the CURRENT list URL as `from`, so Back returns here exactly
  // as it was.
  function detailHref(requestId: string): string {
    const listPath = `${base}/requests`;
    const search = filtersToSearch({ ...activeFilters, trace: undefined });
    return requestDetailHref(listPath, requestId, listPath + (search ? `?${search}` : ""));
  }

  // The list is 140rem wide or more → list + pane. Measured on the list, not the viewport.
  const XL_PX = 140 * 16;
  let wrap = $state<HTMLElement | null>(null);
  let wrapWidth = $state(0);
  $effect(() => {
    const el = wrap;
    if (!el) return;
    wrapWidth = el.clientWidth;
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => (wrapWidth = el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  });
  const xl = $derived(wrapWidth >= XL_PX);
  const previewId = $derived(activeFilters.trace);
  const previewRow = $derived(
    previewId ? (paged.items.find((r) => r.request_id === previewId) ?? null) : null,
  );

  function openPreview(row: PortalRequestRow): void {
    const search = filtersToSearch({ ...activeFilters, trace: row.request_id });
    void goto(`?${search}`, { keepFocus: true, noScroll: true });
  }
  function closePreview(): void {
    const search = filtersToSearch({ ...activeFilters, trace: undefined });
    void goto(search ? `?${search}` : "?", { keepFocus: true, noScroll: true });
  }

  async function findByTrace(): Promise<void> {
    if (!trace || findingTrace) return;
    findingTrace = true;
    traceError = "";
    try {
      const result = await getRequestByTrace(trace);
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
    await loader.reset();
  }
</script>

{#snippet decidedFilter()}
  <Select
    data-testid="filter-decided-by"
    aria-label={$t("Decided by")}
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
{/snippet}

{#snippet laneFilter()}
  {#if allowedLanes === null}
    <input
      data-testid="filter-lane"
      class="input"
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

<section class="@container flex w-full flex-col gap-4">
  <PageHeader
    title={$t("Requests")}
    description={$t("Your requests, filtered by time, status, model, or lane.")}
  >
    {#snippet secondary()}
      <RefreshControl onRefresh={refresh} />
    {/snippet}
  </PageHeader>

  <!-- Toolbar: time window, then one row of filters. Selects and the result switch apply on
       change; the text boxes apply on Enter or the search button. -->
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
      <div class="max-md:hidden">{@render laneFilter()}</div>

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
        </Popover>
      </div>

      <div class="relative min-w-48 flex-1 md:max-w-sm">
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

      <input
        data-testid="filter-session"
        class="input w-44 max-md:hidden"
        type="search"
        autocomplete="off"
        aria-label={$t("Session")}
        bind:value={session}
        maxlength={256}
        placeholder={$t("Session name or ID")}
      />

      <button
        type="button"
        data-testid="more-filters"
        class="btn-secondary md:hidden"
        onclick={() => (moreOpen = true)}
      >
        {$t("More filters")}{moreCount > 0 ? ` (${moreCount})` : ""}
      </button>

      <!-- Open one request by its trace ID (kept from the previous list). -->
      <div class="flex items-center gap-2 md:ml-auto">
        <input
          data-testid="filter-trace"
          class="input w-full sm:w-52"
          type="search"
          autocomplete="off"
          aria-label={$t("Find by trace ID")}
          placeholder={$t("Open by trace ID")}
          bind:value={trace}
          disabled={findingTrace}
          onkeydown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void findByTrace();
            }
          }}
        />
        <button
          type="button"
          data-testid="find-by-trace"
          class="btn-secondary"
          disabled={!trace || findingTrace}
          onclick={() => void findByTrace()}
        >
          {findingTrace ? $t("Loading…") : $t("Find")}
        </button>
      </div>
    </form>

    {#if traceError}
      <p class="alert-error" role="alert">{traceError}</p>
    {/if}

    {#if anyActive}
      <div class="flex flex-wrap items-center gap-2" data-testid="active-filters">
        {#if activeFilters.status}
          {@render chip("status", $t(enumLabel("status", activeFilters.status)), () =>
            go({ status: undefined }),
          )}
        {/if}
        {#if activeFilters.lane}
          {@render chip("lane", activeFilters.lane, () => go({ lane: undefined }))}
        {/if}
        {#if activeFilters.decidedBy}
          {@render chip(
            "decided-by",
            $t(enumLabel("decidedBy", activeFilters.decidedBy)),
            () => go({ decidedBy: undefined }),
          )}
        {/if}
        {#if activeFilters.model}
          {@render chip("model", activeFilters.model, () => go({ model: undefined }), true)}
        {/if}
        {#if activeFilters.session}
          {@render chip("session", activeFilters.session, () => go({ session: undefined }), true)}
        {/if}
        <button type="button" data-testid="filter-reset" class="link-inline text-sm" onclick={clearAll}
          >{$t("Clear filters")}</button
        >
      </div>
    {/if}
  </div>

  {#if moreOpen}
    <Sheet label={$t("More filters")} closeLabel={$t("Close")} onclose={() => (moreOpen = false)}>
      <form
        class="flex flex-col gap-4 pb-2"
        onsubmit={(e) => {
          e.preventDefault();
          moreOpen = false;
          go();
        }}
      >
        <div class="field">
          <span class="field-label">{$t("Lane")}</span>
          {@render laneFilter()}
        </div>
        <div class="field">
          <span class="field-label">{$t("Decided by")}</span>
          {@render decidedFilter()}
        </div>
        <label class="field">
          <span class="field-label">{$t("Session")}</span>
          <input
            data-testid="filter-session"
            class="input"
            type="search"
            autocomplete="off"
            bind:value={session}
            maxlength={256}
            placeholder={$t("Session name or ID")}
          />
        </label>
        <button type="submit" class="btn-primary">{$t("Apply")}</button>
      </form>
    </Sheet>
  {/if}

  <div
    bind:this={wrap}
    class="grid gap-4"
    style:grid-template-columns={xl ? "minmax(0, 55fr) minmax(0, 45fr)" : undefined}
  >
    <div class="flex min-w-0 flex-col gap-3">
      {#if paged.total !== null}
        <p data-testid="requests-total" class="text-sm text-ink-muted">
          {$t("{total} requests", { total: formatNumber(paged.total, $locale) })}
        </p>
      {/if}

      {#if paged.items.length > 0}
        <RequestsTable
          items={paged.items}
          {detailHref}
          onSelect={xl ? openPreview : undefined}
          selectedId={xl ? (previewId ?? null) : undefined}
        />
      {:else if !paged.loading && !paged.error}
        <div data-testid="requests-empty" class="empty-state">
          <p class="font-medium text-ink-body">{$t("No requests match these filters.")}</p>
          <p class="mt-1 text-ink-muted">
            {$t("Try widening the date range or clearing filters.")}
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
          {$t("Loading…")}
        </div>
      {:else if paged.error}
        <div class="flex flex-col items-center gap-2 py-4 text-sm text-ink-muted">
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
    </div>

    {#if xl}
      <div class="min-w-0">
        {#if previewRow}
          {#key previewRow.request_id}
            <RequestPreview
              row={previewRow}
              fullHref={detailHref(previewRow.request_id)}
              onclose={closePreview}
            />
          {/key}
        {:else}
          <div class="empty-state sticky top-4" data-testid="preview-empty">
            {$t("Select a request to preview it here.")}
          </div>
        {/if}
      </div>
    {/if}
  </div>
</section>
