<script lang="ts">
  import { REFRESH_STORAGE } from "$lib/refresh";
  import { problem, problemText, type Problem } from "$lib/network-error";
  import {
    RefreshControl,
    readPageWindow,
    Callout,
    Card,
    CardGrid,
    EmptyState,
    MemoryConfirmDelete,
    MemoryFactsTable,
    MemoryStats,
    MemorySummaryCard,
    Page,
    Segmented,
    SkeletonRows,
    Switch,
    Toolbar,
    type MemoryFactRow,
  } from "@helm/ui";
  import { goto } from "$app/navigation";
  import { page as pageStore } from "$app/stores";
  import { onDestroy, untrack } from "svelte";
  import { locale, t } from "$lib/i18n";
  import { formatNumber, formatTimestamp } from "$lib/format";
  import { ApiError } from "$lib/api/client";
  import {
    getMe,
    getMemoryStats,
    updateMemorySettings,
    type Me,
    type MemoryStats as MemoryStatsData,
  } from "$lib/api/portal";
  import { toMemorySwitchRequest } from "$lib/api/memory-settings";
  import {
    deleteFact,
    deleteReflection,
    listFacts,
    listReflections,
    setPinned,
    setDisabled,
    markUseful,
    type Fact,
    type FactCreateResult,
    type FactStatusFilter,
    type Reflection,
  } from "$lib/api/memory";
  import {
    parseFactFilter,
    withFactFilter,
    type FactFilter,
  } from "$lib/memory-filter";
  import {
    memoryDeleteLabels,
    memoryFactsLabels,
    memoryModeWords,
    memoryStatsLabels,
    memorySummaryLabels,
  } from "$lib/memory-labels";
  import AddFactDialog from "$lib/components/AddFactDialog.svelte";
  import EvidenceSearch from "$lib/components/EvidenceSearch.svelte";
  import EditFactDialog from "$lib/components/EditFactDialog.svelte";
  import EditReflectionDialog from "$lib/components/EditReflectionDialog.svelte";
  import MemorySettingsDialog from "$lib/components/MemorySettingsDialog.svelte";

  // The key holder's memory, in the order a person reads it: is memory on and whose is it
  // (the switch, with the numbers), the project summary, the remembered facts as one table
  // that loads as you scroll, and a search through the original conversations. The scope is
  // fixed to the key's own memory. Words come from the shared memory labels.
  const FACT_WINDOW = 25;
  const FACT_LIMIT = 100; // memory_list maximum per request
  const FACT_SEARCH_WINDOWS = 8;
  const SEARCH_DELAY_MS = 300;

  let me = $state<Me | null>(null);
  let stats = $state<MemoryStatsData | null>(null);
  let statsError = $state(false);
  // The numbers are on their way (and none are on screen yet): the card draws grey bars.
  let statsLoading = $state(true);
  let latestStatsLoad = 0;
  let facts = $state<Fact[]>([]);
  let reflections = $state<Reflection[]>([]);
  let loading = $state(true);
  let disabled = $state(false);
  // A failure is kept as a key and translated where it is drawn, so one that arrives before
  // the language file has loaded still reads in the person's language.
  let error = $state<Problem | null>(null);
  // The first read failed: there is nothing to show, and "nothing" must not look like empty
  // memory.
  let loadFailed = $state(false);
  let notice = $state<string | null>(null);
  let total = $state(0);
  let generation = 0;
  let paging = $state(false);
  let moreError = $state(false);

  // Everything you can see is in the URL: the settings dialog (?settings=1), the add dialog
  // (?add=1), an open fact (?fact=<id>), the search text and the status filter (?q=,
  // ?status=). A copied link, refresh and the back button restore them (the My key page
  // links to ?settings=1).
  const showSettings = $derived(
    $pageStore.url.searchParams.get("settings") === "1",
  );
  const showAddFact = $derived($pageStore.url.searchParams.get("add") === "1");
  const factParam = $derived($pageStore.url.searchParams.get("fact"));
  const filter = $derived(parseFactFilter($pageStore.url.searchParams));

  function navigate(search: string, replace = false): void {
    void goto(search ? `?${search}` : "?", {
      keepFocus: true,
      noScroll: true,
      replaceState: replace,
    });
  }
  type DialogParam = "settings" | "add" | "fact";
  function setParam(
    name: DialogParam,
    value: string | null,
    replace: boolean,
  ): void {
    const next = new URLSearchParams($pageStore.url.searchParams);
    if (value === null) next.delete(name);
    else next.set(name, value);
    navigate(next.toString(), replace);
  }
  // A dialog opened from this page adds a history entry, so Back closes it, and closing it
  // takes that same step back (no duplicate entry). A dialog restored from a link or a
  // reload has nothing to step back to, so its URL is replaced instead.
  let dialogPushed = false;
  function openParam(name: DialogParam, value: string): void {
    dialogPushed = true;
    setParam(name, value, false);
  }
  function closeParam(name: DialogParam): void {
    if (dialogPushed) {
      dialogPushed = false;
      history.back();
    } else setParam(name, null, true);
  }
  $effect(() => {
    const open = ["settings", "add", "fact"].some((name) =>
      $pageStore.url.searchParams.has(name),
    );
    if (!open) dialogPushed = false;
  });
  // The filter replaces the history entry, so back does not step through every keystroke.
  function setFilter(next: FactFilter): void {
    navigate(withFactFilter($pageStore.url.search.slice(1), next), true);
  }

  let editingReflection = $state<Reflection | null>(null);
  let confirmingFactDelete = $state<Fact | null>(null);
  let confirmingReflectionDelete = $state<Reflection | null>(null);
  let deleting = $state(false);
  let deleteError = $state<Problem | null>(null);
  const deleteErrorText = $derived(
    deleteError ? problemText(deleteError, $t) : null,
  );

  const sharedPool = $derived(me?.memory.project_name ?? null);
  const modeWords = $derived(memoryModeWords($t));
  const num = (value: number): string => formatNumber(value, $locale);
  /** A time for people: no seconds. The facts table keeps the full time in a tooltip. */
  const when = (iso: string): string =>
    formatTimestamp(iso, $locale, { seconds: false });
  const whenFull = (iso: string): string => formatTimestamp(iso, $locale);

  // Typing searches after a short pause; Enter searches now.
  let searchText = $state(untrack(() => filter.search));
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  function commitSearch(): void {
    if (searchTimer !== null) clearTimeout(searchTimer);
    searchTimer = null;
    const text = searchText.trim();
    if (text !== filter.search) setFilter({ ...filter, search: text });
  }
  function scheduleSearch(): void {
    if (searchTimer !== null) clearTimeout(searchTimer);
    searchTimer = setTimeout(commitSearch, SEARCH_DELAY_MS);
  }
  $effect(() => {
    const fromUrl = filter.search;
    untrack(() => {
      if (searchText.trim() !== fromUrl) searchText = fromUrl;
    });
  });
  onDestroy(() => {
    if (searchTimer !== null) clearTimeout(searchTimer);
  });

  // A confirmation fades after a few seconds; a problem stays until the next action.
  $effect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => (notice = null), 6000);
    return () => clearTimeout(timer);
  });

  async function loadStats(): Promise<void> {
    const loadId = ++latestStatsLoad;
    statsLoading = true;
    statsError = false;
    try {
      const nextStats = await getMemoryStats();
      if (loadId === latestStatsLoad) {
        stats = nextStats;
        statsError = false;
      }
    } catch (failure) {
      if (loadId !== latestStatsLoad) return;
      if (
        failure instanceof ApiError &&
        failure.status === 503 &&
        failure.code === "memory_unavailable"
      )
        return;
      statsError = true;
    } finally {
      if (loadId === latestStatsLoad) statsLoading = false;
    }
  }

  async function load(first = false, refreshStats = true): Promise<void> {
    const current = ++generation;
    const { search, status } = filter;
    if (refreshStats) void loadStats();
    if (first) {
      loading = true;
      facts = [];
      reflections = [];
      total = 0;
      confirmingFactDelete = null;
      confirmingReflectionDelete = null;
      editingReflection = null;
      error = null;
      loadFailed = false;
      disabled = false;
    }
    paging = false;
    moreError = false;
    const previous = facts;
    const size = Math.max(FACT_WINDOW, previous.length);
    try {
      const [identity, page, summaries] = await Promise.all([
        getMe(),
        readPageWindow(
          size,
          FACT_LIMIT,
          async (page, limit) => {
            const result = await listFacts({
              search,
              status,
              limit,
              offset: (page - 1) * limit,
            });
            return { items: result.facts, total: result.total };
          },
          (fact) => fact.id,
        ),
        listReflections({ includeInactive: true, limit: FACT_WINDOW }),
      ]);
      if (current !== generation) return;
      error = null;
      loadFailed = false;
      disabled = false;
      me = identity;
      // A scroll may already have appended another batch while this refresh was pending.
      if (paging || previous !== facts) return;
      facts = page.items;
      total = page.total;
      reflections = summaries.reflections;
    } catch (e) {
      if (current !== generation) return;
      if (
        e instanceof Error &&
        (e.message.includes("not enabled") || e.message.includes("404"))
      )
        disabled = true;
      else error = problem(e, "Failed to load memory");
      if (facts.length === 0 && reflections.length === 0) loadFailed = true;
    } finally {
      if (current === generation) loading = false;
    }
  }
  function refresh() {
    if (!loading && !paging) return load();
  }

  async function nextPage() {
    if (paging) return;
    const current = generation;
    paging = true;
    error = null;
    try {
      const page = await listFacts({
        ...filter,
        offset: facts.length,
        limit: FACT_WINDOW,
      });
      if (current !== generation) return;
      const seen = new Set(facts.map((x) => x.id));
      const added = page.facts.filter((x) => !seen.has(x.id));
      facts = [...facts, ...added];
      total = added.length ? page.total : facts.length;
    } catch (e) {
      if (current === generation) {
        error = problem(e, "Failed to load memory");
        moreError = true;
      }
    } finally {
      if (current === generation) paging = false;
    }
  }
  let priorFilter = "";
  $effect(() => {
    const key = JSON.stringify([filter.status, filter.search]);
    if (key === priorFilter) return;
    const initial = !priorFilter;
    priorFilter = key;
    untrack(() => void load(true, initial));
  });

  // An open fact (?fact=<id>) is read from the loaded rows; more windows are fetched (a few)
  // when it is further down, and a dead link is dropped instead of showing nothing.
  const editingFact = $derived(
    factParam === null ? null : (facts.find((f) => f.id === factParam) ?? null),
  );
  $effect(() => {
    const id = factParam;
    if (id === null || loading || paging) return;
    const known = facts.some((f) => f.id === id);
    untrack(() => {
      if (known) return;
      if (
        moreError ||
        facts.length >= total ||
        facts.length >= FACT_SEARCH_WINDOWS * FACT_WINDOW
      )
        setParam("fact", null, true);
      else void nextPage();
    });
  });

  async function curate(row: Fact, action: "pin" | "disable" | "useful") {
    const current = generation;
    error = null;
    notice = null;
    try {
      if (action === "useful") await markUseful(row);
      else if (action === "pin") await setPinned(row);
      else if (!(await setDisabled(row)).changed)
        throw new Error($t("No changes were made."));
      if (current === generation) await load();
    } catch (e) {
      if (current === generation) error = problem(e, "Failed to save settings");
    }
  }
  // A live fact is one that is in effect: active and not replaced by a newer one.
  const isLive = (fact: Fact): boolean =>
    fact.status === "active" && !fact.superseded;

  function onFactCreated(result: FactCreateResult): void {
    error = null;
    notice = result.deduped
      ? $t("That fact already exists — no duplicate was created.")
      : result.superseded.length > 0
        ? $t("Fact added — it replaced an older fact on the same subject.")
        : $t("Fact added.");
    // Show the live view so the new row is visible: when a filter hides it, one URL change
    // closes the dialog and clears the filter; otherwise the dialog just steps back.
    if (filter.status !== "active" || filter.search !== "") {
      const next = new URLSearchParams(
        withFactFilter($pageStore.url.search.slice(1), {
          search: "",
          status: "active",
        }),
      );
      next.delete("add");
      navigate(next.toString(), true);
    } else {
      closeParam("add");
      void load();
    }
  }

  function onFactSaved(_updated: Fact): void {
    closeParam("fact");
    void load();
    notice = $t("Fact updated.");
  }

  function onReflectionSaved(updated: Reflection): void {
    reflections = reflections.map((reflection) =>
      reflection.id === updated.id ? updated : reflection,
    );
    editingReflection = null;
    notice = $t("Summary updated.");
    void loadStats();
  }

  // The on/off switch saves the same setting the dialog does, with only "on" changed.
  let switching = $state(false);
  async function setMemoryEnabled(enabled: boolean): Promise<void> {
    if (!me || switching) return;
    switching = true;
    error = null;
    try {
      const result = await updateMemorySettings(
        toMemorySwitchRequest(me.memory, enabled),
      );
      me = { ...me, memory: result.memory };
      notice = $t("Saved");
    } catch (e) {
      error = problem(e, "Failed to save settings");
    } finally {
      switching = false;
    }
  }

  function onSettingsSaved(memory: Me["memory"]): void {
    if (me) me = { ...me, memory };
    closeParam("settings");
    notice = $t("Saved");
    // A project change selects a different memory pool. Reload immediately so
    // the page never keeps showing facts or the summary of the old pool.
    void load(true);
  }

  function askDeleteFact(fact: Fact): void {
    error = null;
    deleteError = null;
    confirmingFactDelete = fact;
  }

  async function confirmDeleteFact(): Promise<void> {
    const fact = confirmingFactDelete;
    if (!fact || deleting) return;
    deleting = true;
    deleteError = null;
    try {
      notice = null;
      const { deleted } = await deleteFact(fact.id);
      confirmingFactDelete = null;
      // Deleted from inside its edit dialog: that dialog has nothing left to edit.
      if (factParam !== null) closeParam("fact");
      notice = deleted ? $t("Fact deleted.") : $t("No changes were made.");
      await load();
    } catch (e) {
      deleteError = problem(e, "Failed to delete fact");
    } finally {
      deleting = false;
    }
  }

  async function confirmDeleteReflection(): Promise<void> {
    const reflection = confirmingReflectionDelete;
    if (!reflection || deleting) return;
    deleting = true;
    deleteError = null;
    try {
      notice = null;
      const { deleted } = await deleteReflection(
        reflection.id,
        reflection.status === "archived",
      );
      confirmingReflectionDelete = null;
      notice = deleted ? $t("Summary deleted.") : $t("No changes were made.");
      await load();
    } catch (e) {
      deleteError = problem(e, "Failed to delete summary");
    } finally {
      deleting = false;
    }
  }

  const statusOptions = $derived<
    Array<{ value: FactStatusFilter; label: string }>
  >([
    { value: "active", label: $t("Active") },
    { value: "superseded", label: $t("Replaced") },
    { value: "archived", label: $t("Archived") },
    { value: "pruned", label: $t("Deleted") },
    { value: "all", label: $t("All") },
  ]);

  const factRows = $derived<MemoryFactRow[]>(
    facts.map((fact) => ({
      id: fact.id,
      subject: fact.subjectKey,
      text: fact.factText,
      importance: fact.importance,
      status: fact.status,
      superseded: fact.status === "active" && fact.superseded,
      pinned: fact.pinned === true,
      disabled: fact.disabled === true,
      source: fact.source ? fact.source.kind : null,
      at: fact.updatedAt ?? fact.validFrom ?? fact.createdAt,
    })),
  );

  // The heading counts only while the list is narrowed: unfiltered, the number is in the
  // numbers card above and would just be printed twice.
  const narrowed = $derived(filter.search !== "" || filter.status !== "active");
  const factsMeta = $derived(
    narrowed && !loading
      ? $t("Found {count}", { count: num(total) })
      : undefined,
  );

  const emptyFactsTitle = $derived(
    filter.search !== ""
      ? $t("No facts contain “{query}”", { query: filter.search })
      : filter.status === "superseded"
        ? $t("No replaced facts")
        : filter.status === "archived"
          ? $t("No archived facts")
          : filter.status === "pruned"
            ? $t("No deleted facts")
            : $t("No facts remembered yet"),
  );

  function openFact(row: { id: string }): void {
    openParam("fact", row.id);
  }
  const factOf = (row: { id: string }): Fact | undefined =>
    facts.find((fact) => fact.id === row.id);
  function askDeleteReflection(row: { id: string }): void {
    deleteError = null;
    confirmingReflectionDelete =
      reflections.find((item) => item.id === row.id) ?? null;
  }
  function startEditReflection(row: { id: string }): void {
    editingReflection = reflections.find((item) => item.id === row.id) ?? null;
  }
</script>

{#snippet factMenu(row: MemoryFactRow)}
  {@const fact = factOf(row)}
  {#if fact}
    <button type="button" class="menu-item" onclick={() => openFact(row)}
      >{$t("Edit")}</button
    >
    {#if isLive(fact)}
      <button
        type="button"
        class="menu-item"
        onclick={() => void curate(fact, "useful")}>{$t("Mark helpful")}</button
      >
      <button
        type="button"
        class="menu-item"
        onclick={() => void curate(fact, "pin")}
        >{fact.pinned ? $t("Unpin") : $t("Pin")}</button
      >
    {/if}
    {#if isLive(fact) || fact.disabled}
      <button
        type="button"
        class="menu-item"
        onclick={() => void curate(fact, "disable")}
        >{fact.disabled ? $t("Restore topic") : $t("Disable topic")}</button
      >
    {/if}
    <div role="separator" class="my-1 border-t border-border-hair"></div>
    <button
      type="button"
      class="menu-item-danger"
      onclick={() => askDeleteFact(fact)}>{$t("Delete")}</button
    >
  {/if}
{/snippet}

{#snippet noFacts()}
  <div data-testid="facts-empty">
    <EmptyState
      title={emptyFactsTitle}
      description={filter.search === "" &&
      (filter.status === "active" || filter.status === "all")
        ? $t(
            "Once memory is on, Helm notes facts from your conversations. You can also add one yourself.",
          )
        : undefined}
    >
      {#snippet action()}
        {#if filter.search !== ""}
          <button
            type="button"
            class="btn-secondary"
            onclick={() => setFilter({ ...filter, search: "" })}
            >{$t("Clear search")}</button
          >
        {:else if filter.status !== "active" && filter.status !== "all"}
          <button
            type="button"
            class="btn-secondary"
            onclick={() => setFilter({ ...filter, status: "active" })}
            >{$t("Show active facts")}</button
          >
        {:else}
          <button
            type="button"
            class="btn-secondary"
            onclick={() => openParam("add", "1")}>{$t("Add fact")}</button
          >
        {/if}
      {/snippet}
    </EmptyState>
  </div>
{/snippet}

<Page
  title={$t("Memory")}
  description={$t("Read, correct or delete what Helm remembered.")}
  testid="memory-page"
  canvas
>
  {#snippet secondary()}
    <RefreshControl {...REFRESH_STORAGE} onRefresh={refresh} />
    <button
      type="button"
      class="btn-secondary"
      disabled={!me}
      onclick={() => openParam("settings", "1")}
    >
      {$t("Memory settings")}
    </button>
  {/snippet}

  {#if !loading && !disabled}
    {#if error && !loadFailed}
      <Callout tone="danger">{problemText(error, $t)}</Callout>
    {/if}
    {#if notice}
      <Callout tone="success">{notice}</Callout>
    {/if}
  {/if}

  <CardGrid testid="memory-grid">
    {#if (me && !disabled) || stats || statsError || loading}
      <Card padding="none" testid="memory-status-card">
        {#if me && !disabled}
          <section
            class="flex flex-wrap items-center gap-x-4 gap-y-2 px-[var(--space-card)] pt-5 pb-2"
            data-testid="memory-status-strip"
          >
            <Switch
              data-testid="memory-switch"
              label={$t("Memory")}
              checked={me.memory.mode !== "off"}
              disabled={me.role === "root" || switching}
              onchange={(next) => void setMemoryEnabled(next)}
            />
            <div class="min-w-[12rem] flex-1">
              <p
                class="text-body font-medium text-ink-strong"
                data-testid="memory-state"
              >
                {me.memory.mode !== "off"
                  ? `${$t("Memory is on")} · ${modeWords[me.memory.mode]}`
                  : $t("Memory is off")}
              </p>
              <p class="text-caption text-ink-muted" data-testid="memory-scope">
                {#if sharedPool}
                  {$t('Shared with the other keys in project "{project}"', {
                    project: sharedPool,
                  })}
                {:else}
                  {$t("Only this key uses it")}
                {/if}
              </p>
            </div>
          </section>
          <p
            class="px-[var(--space-card)] pb-4 text-body text-ink-muted"
            data-testid="memory-explainer"
          >
            {$t(
              "Helm notes small facts from your conversations and keeps a summary, so later requests can use them. Do not store passwords or other secrets.",
            )}
          </p>
        {/if}
        {#if stats || statsLoading}
          <!-- Before the first numbers, the same strip is drawn as grey bars (stats = null). A
               refresh keeps the numbers on screen until the new ones arrive. -->
          <div
            class="px-[var(--space-card)] py-4 {me && !disabled
              ? 'border-t border-border-hair'
              : ''}"
            role={stats ? undefined : "status"}
            aria-label={stats ? undefined : $t("Loading…")}
          >
            <MemoryStats
              {stats}
              labels={memoryStatsLabels($t)}
              formatNumber={num}
              formatTime={when}
              testid="memory-stats"
            />
          </div>
        {:else if statsError}
          <div
            class="flex flex-wrap items-center gap-3 px-[var(--space-card)] py-4"
            role="alert"
            data-testid="memory-stats-error"
          >
            <p class="text-body text-danger-fg">
              {$t("Could not load memory statistics.")}
            </p>
            <button
              type="button"
              class="btn-secondary"
              onclick={() => void loadStats()}>{$t("Try again")}</button
            >
          </div>
        {/if}
      </Card>
    {/if}

    {#if loading}
      <!-- The summary and the facts as grey shapes of their final size. -->
      <MemorySummaryCard
        reflections={[]}
        loading
        labels={memorySummaryLabels($t)}
        formatNumber={num}
        formatTime={when}
        testid="memory-reflections"
      />
      <Card
        title={$t("Remembered facts")}
        padding="none"
        testid="memory-loading"
      >
        <div role="status" aria-label={$t("Loading…")}>
          <SkeletonRows rows={5} lines={2} />
        </div>
      </Card>
    {:else if disabled}
      <Card>
        <EmptyState title={$t("Memory is not enabled for this gateway.")} />
      </Card>
    {:else if loadFailed}
      <Card padding="none" testid="memory-load-error">
        <div
          class="flex flex-wrap items-center gap-3 px-[var(--space-card)] py-4"
          role="alert"
        >
          <p class="text-body text-danger-fg">
            {error ? problemText(error, $t) : $t("Failed to load memory")}
          </p>
          <button
            type="button"
            class="btn-secondary"
            onclick={() => void load(true)}>{$t("Try again")}</button
          >
        </div>
      </Card>
    {:else}
      <MemorySummaryCard
        reflections={reflections.map((r) => ({
          id: r.id,
          text: r.reflectionText,
          version: r.version,
          updatedAt: r.updatedAt,
          status: r.status,
        }))}
        labels={memorySummaryLabels($t)}
        formatNumber={num}
        formatTime={when}
        locale={$locale}
        onEdit={startEditReflection}
        onDelete={askDeleteReflection}
        showPrevious={filter.status === "all"}
        testid="memory-reflections"
      />

      <!-- Search of the original conversations sits ABOVE the facts: the facts list loads as
           you scroll, so anything placed after it could never be reached. -->
      {#if me}
        <Card
          title={$t("Find in the original conversations")}
          testid="evidence-search"
        >
          <EvidenceSearch />
        </Card>
      {/if}

      <!-- The facts: ONE toolbar row, then a table that loads as you scroll. -->
      <Card
        title={$t("Remembered facts")}
        meta={factsMeta}
        padding="none"
        testid="memory-facts"
      >
        <div class="border-b border-border-hair px-[var(--space-card)] py-3">
          <Toolbar
            activeCount={(filter.search ? 1 : 0) +
              (filter.status !== "active" ? 1 : 0)}
            filtersLabel={$t("Filters")}
            closeLabel={$t("Close")}
          >
            {#snippet start()}
              <form
                class="w-full sm:w-72"
                onsubmit={(e) => {
                  e.preventDefault();
                  commitSearch();
                }}
              >
                <input
                  type="search"
                  class="input"
                  aria-label={$t("Search facts")}
                  placeholder={$t("Search fact text or subject")}
                  bind:value={searchText}
                  oninput={scheduleSearch}
                />
              </form>
              <Segmented
                label={$t("Fact status filter")}
                value={filter.status}
                options={statusOptions}
                onchange={(value) => setFilter({ ...filter, status: value })}
              />
            {/snippet}
            {#snippet end()}
              <button
                type="button"
                data-testid="add-fact"
                class="btn-primary-sm"
                onclick={() => openParam("add", "1")}
              >
                {$t("Add fact")}
              </button>
            {/snippet}
          </Toolbar>
        </div>

        <MemoryFactsTable
          rows={factRows}
          statusFilter={filter.status}
          labels={memoryFactsLabels($t)}
          formatTime={when}
          formatTimeFull={whenFull}
          onOpen={openFact}
          rowMenu={factMenu}
          onMore={!paging && !moreError && facts.length < total
            ? () => void nextPage()
            : undefined}
          loading={paging}
          empty={noFacts}
          testid="fact-list"
        />
        {#if paging}
          <p
            class="px-[var(--space-card)] py-3 text-caption text-ink-muted"
            role="status"
            data-testid="facts-more"
          >
            {$t("Loading more…")}
          </p>
        {/if}
        {#if moreError}
          <div
            class="flex flex-wrap items-center gap-3 px-[var(--space-card)] py-4"
            data-testid="facts-error"
          >
            <p class="text-body text-danger-fg">
              {$t("The facts could not be loaded.")}
            </p>
            <button
              type="button"
              class="btn-secondary"
              onclick={() => {
                moreError = false;
                error = null;
                void nextPage();
              }}>{$t("Try again")}</button
            >
          </div>
        {/if}
      </Card>
    {/if}
  </CardGrid>
</Page>

{#if showSettings && me}
  <MemorySettingsDialog
    {me}
    onsaved={onSettingsSaved}
    onclose={() => closeParam("settings")}
  />
{/if}

{#if showAddFact}
  <AddFactDialog onsaved={onFactCreated} onclose={() => closeParam("add")} />
{/if}

{#if editingFact}
  <EditFactDialog
    fact={editingFact}
    onsaved={onFactSaved}
    ondelete={() => askDeleteFact(editingFact)}
    onclose={() => closeParam("fact")}
  />
{/if}

{#if editingReflection}
  <EditReflectionDialog
    reflection={editingReflection}
    onsaved={onReflectionSaved}
    onclose={() => (editingReflection = null)}
  />
{/if}

{#if confirmingFactDelete}
  <MemoryConfirmDelete
    title={$t("Delete this fact?")}
    quote={confirmingFactDelete.factText}
    body={$t(
      "Only this fact is removed. The conversation it came from stays, so Helm may learn it again.",
    )}
    labels={memoryDeleteLabels($t)}
    busy={deleting}
    error={deleteErrorText}
    onconfirm={confirmDeleteFact}
    onclose={() => (confirmingFactDelete = null)}
  />
{/if}

{#if confirmingReflectionDelete}
  <MemoryConfirmDelete
    title={$t("Delete this summary?")}
    body={confirmingReflectionDelete.status === "active"
      ? $t("Helm stops using this summary. It is archived, not erased.")
      : $t(
          "Every earlier version of this summary is removed for good. The conversations and facts are not affected.",
        )}
    labels={memoryDeleteLabels($t)}
    busy={deleting}
    error={deleteErrorText}
    onconfirm={confirmDeleteReflection}
    onclose={() => (confirmingReflectionDelete = null)}
  />
{/if}
