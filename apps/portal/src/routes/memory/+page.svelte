<script lang="ts">
  import { errorText } from "$lib/errors";
  import {
    Callout,
    Card,
    CardGrid,
    DataTable,
    type DataColumn,
    EmptyState,
    Page,
    Select,
    StatStrip,
    Switch,
    Toolbar,
  } from "@helm/ui";
  import { goto } from "$app/navigation";
  import { page as pageStore } from "$app/stores";
  import { onDestroy, untrack } from "svelte";
  import { locale, t } from "$lib/i18n";
  import { enumLabel } from "$lib/format/enum-labels";
  import {
    formatCount,
    formatLatestTimestamp,
    formatTimestamp,
  } from "$lib/format";
  import { ApiError } from "$lib/api/client";
  import {
    getMe,
    getMemoryStats,
    updateMemorySettings,
    type Me,
    type MemoryStats,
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
  import AddFactDialog from "$lib/components/AddFactDialog.svelte";
  import EvidenceSearch from "$lib/components/EvidenceSearch.svelte";
  import EditFactDialog from "$lib/components/EditFactDialog.svelte";
  import EditReflectionDialog from "$lib/components/EditReflectionDialog.svelte";
  import MemorySettingsDialog from "$lib/components/MemorySettingsDialog.svelte";
  import Modal from "$lib/components/Modal.svelte";
  import RefreshControl from "$lib/components/RefreshControl.svelte";

  // The same record layout as the admin memory page, with the scope fixed to the key's own
  // memory: a summary on top, the remembered facts below as one table that loads as you
  // scroll. The status strip with the on/off switch stays at the top.
  const FACT_WINDOW = 25;
  const SEARCH_DELAY_MS = 300;

  let me = $state<Me | null>(null);
  let stats = $state<MemoryStats | null>(null);
  let statsError = $state(false);
  let latestStatsLoad = 0;
  let facts = $state<Fact[]>([]);
  let reflections = $state<Reflection[]>([]);
  let loading = $state(true);
  let disabled = $state(false);
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let total = $state(0);
  let reflectionTotal = $state(0);
  let generation = 0;
  let paging = $state(false);
  let moreError = $state(false);
  let showAddFact = $state(false);

  // The help panel and the settings dialog are part of the URL (?help=1, ?settings=1), and
  // so are the search text and the status filter (?q=, ?status=): a copied link, refresh
  // and the back button restore them (the My key page links to ?settings=1).
  const showInfo = $derived($pageStore.url.searchParams.get("help") === "1");
  const showSettings = $derived(
    $pageStore.url.searchParams.get("settings") === "1",
  );
  const filter = $derived(parseFactFilter($pageStore.url.searchParams));

  function navigate(search: string, replace = false): void {
    void goto(search ? `?${search}` : "?", {
      keepFocus: true,
      noScroll: true,
      replaceState: replace,
    });
  }
  function setFlag(name: "help" | "settings", on: boolean): void {
    const next = new URLSearchParams($pageStore.url.searchParams);
    if (on) next.set(name, "1");
    else next.delete(name);
    navigate(next.toString());
  }
  // The filter replaces the history entry, so back does not step through every keystroke.
  function setFilter(next: FactFilter): void {
    navigate(withFactFilter($pageStore.url.search.slice(1), next), true);
  }

  let editingFact = $state<Fact | null>(null);
  let editingReflection = $state<Reflection | null>(null);
  let confirmingFactDelete = $state<Fact | null>(null);
  let confirmingReflectionDelete = $state<Reflection | null>(null);

  const sharedPool = $derived(me?.memory.project_name ?? null);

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

  async function loadStats(): Promise<void> {
    const loadId = ++latestStatsLoad;
    stats = null;
    statsError = false;
    try {
      const nextStats = await getMemoryStats();
      if (loadId === latestStatsLoad) stats = nextStats;
    } catch (failure) {
      if (loadId !== latestStatsLoad) return;
      if (
        failure instanceof ApiError &&
        failure.status === 503 &&
        failure.code === "memory_unavailable"
      )
        return;
      statsError = true;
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
      reflectionTotal = 0;
      confirmingFactDelete = null;
      confirmingReflectionDelete = null;
      editingFact = null;
      editingReflection = null;
    }
    paging = false;
    moreError = false;
    error = null;
    disabled = false;
    try {
      const [identity, page, summaries] = await Promise.all([
        getMe(),
        listFacts({ search, status, limit: FACT_WINDOW }),
        listReflections({ includeInactive: true, limit: FACT_WINDOW }),
      ]);
      if (current !== generation) return;
      me = identity;
      facts = page.facts;
      total = page.total;
      reflections = summaries.reflections;
      reflectionTotal = summaries.total;
    } catch (e) {
      if (current !== generation) return;
      if (
        e instanceof Error &&
        (e.message.includes("not enabled") || e.message.includes("404"))
      )
        disabled = true;
      else error = errorText(e, $t("Failed to load memory"));
    } finally {
      if (current === generation) loading = false;
    }
  }
  async function nextPage(kind: "fact" | "reflection") {
    if (paging) return;
    const current = generation;
    paging = true;
    error = null;
    try {
      if (kind === "fact") {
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
      } else {
        const page = await listReflections({
          includeInactive: true,
          offset: reflections.length,
          limit: FACT_WINDOW,
        });
        if (current !== generation) return;
        const seen = new Set(reflections.map((x) => x.id));
        const added = page.reflections.filter((x) => !seen.has(x.id));
        reflections = [...reflections, ...added];
        reflectionTotal = added.length ? page.total : reflections.length;
      }
    } catch (e) {
      if (current === generation) {
        error = errorText(e, $t("Failed to load memory"));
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
      if (current === generation)
        error = errorText(e, $t("Failed to save settings"));
    }
  }
  // A live fact is the normal case (a dot); superseded / archived / pruned get a neutral pill.
  function factStatus(fact: Fact): { live: boolean; text: string } {
    if (fact.status === "active") {
      if (fact.superseded) return { live: false, text: $t("Superseded") };
      return { live: true, text: $t("Active") };
    }
    return {
      live: false,
      text: $t(fact.status === "archived" ? "Archived" : "Pruned"),
    };
  }

  function onFactCreated(result: FactCreateResult): void {
    showAddFact = false;
    error = null;
    notice = result.deduped
      ? $t("That fact already exists — no duplicate was created.")
      : result.superseded.length > 0
        ? $t("Fact added — it replaced an older fact on the same subject.")
        : $t("Fact added.");
    const receipt = result.added[0] ?? result.resurrected?.[0];
    if (receipt) notice += " · " + receipt;
    // Show the live view so the new row is visible.
    if (filter.status !== "active" || filter.search !== "") {
      setFilter({ search: "", status: "active" });
    }
    void load();
  }

  function onFactSaved(_updated: Fact): void {
    void load();
    editingFact = null;
    notice = $t("Fact updated.");
    void loadStats();
  }

  function onReflectionSaved(updated: Reflection): void {
    reflections = reflections.map((reflection) =>
      reflection.id === updated.id ? updated : reflection,
    );
    editingReflection = null;
    notice = $t("Reflection updated.");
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
      error = errorText(e, $t("Failed to save settings"));
    } finally {
      switching = false;
    }
  }

  function onSettingsSaved(memory: Me["memory"]): void {
    if (me) me = { ...me, memory };
    setFlag("settings", false);
    notice = $t("Saved");
    // A project change selects a different memory pool. Reload immediately so
    // the page never keeps showing facts/reflections from the previous pool.
    void load(true);
  }

  async function confirmDeleteFact(): Promise<void> {
    const fact = confirmingFactDelete;
    if (!fact) return;
    error = null;
    try {
      notice = null;
      const { deleted } = await deleteFact(fact.id);
      confirmingFactDelete = null;
      notice = deleted ? $t("Fact deleted.") : $t("No changes were made.");
      await load();
    } catch (e) {
      error = errorText(e, $t("Failed to delete fact"));
    }
  }

  async function confirmDeleteReflection(): Promise<void> {
    const reflection = confirmingReflectionDelete;
    if (!reflection) return;
    error = null;
    try {
      notice = null;
      const { deleted } = await deleteReflection(
        reflection.id,
        reflection.status === "archived",
      );
      confirmingReflectionDelete = null;
      notice = deleted
        ? $t("Reflection deleted.")
        : $t("No changes were made.");
      await load();
    } catch (e) {
      error = errorText(e, $t("Failed to delete reflection"));
    }
  }

  const statusOptions = $derived([
    { value: "active", label: $t("Active") },
    { value: "superseded", label: $t("Superseded") },
    { value: "archived", label: $t("Archived") },
    { value: "pruned", label: $t("Pruned") },
    { value: "all", label: $t("All") },
  ]);

  const factColumns = $derived<DataColumn[]>([
    { id: "subject", header: $t("Subject"), primary: true, width: "12rem" },
    { id: "text", header: $t("Content") },
    { id: "importance", header: $t("Importance"), align: "end", width: "fit" },
    { id: "status", header: $t("Status"), width: "fit" },
  ]);

  type StatItem = {
    key: string;
    label: string;
    value: string;
    hint?: string;
    tone?: "warn";
  };

  // The numbers as one flat strip. Unsupported statistics are left out.
  const statItems = $derived<StatItem[]>(
    stats
      ? [
          {
            key: "facts",
            label: $t("Facts"),
            value: `${formatCount(stats.storage.activeFacts)} / ${formatCount(stats.storage.facts)}`,
            hint: $t("Active / total"),
          },
          {
            key: "reflections",
            label: $t("Reflections"),
            value: `${formatCount(stats.storage.activeReflections)} / ${formatCount(stats.storage.reflections)}`,
            hint: $t("Active / total"),
          },
          {
            key: "messages",
            label: $t("Messages"),
            value: formatCount(stats.storage.messages),
          },
          {
            key: "queue",
            label: $t("Queue"),
            value: formatCount(stats.queue.open),
            hint: [
              $t("{count} pending", { count: stats.queue.pending }),
              $t("{count} running", { count: stats.queue.running }),
              $t("{count} failed", { count: stats.queue.failed }),
              ...(stats.queue.staleRunning > 0
                ? [
                    $t("{count} taking too long", {
                      count: stats.queue.staleRunning,
                    }),
                  ]
                : []),
            ].join(" · "),
            tone: stats.queue.staleRunning > 0 ? "warn" : undefined,
          },
        ]
      : [],
  );
</script>

{#snippet reflectionMeta(reflection: Reflection)}
  <span
    class="inline-flex flex-wrap items-center gap-x-2 text-caption text-ink-muted"
  >
    {#if reflection.status === "active"}
      <span class="status-dot status-dot-success">{$t("Active")}</span>
    {:else}
      <span class="badge-neutral">{$t("Archived")}</span>
    {/if}
    <span>{$t("Version")} {reflection.version}</span>
    <span aria-hidden="true">·</span>
    <span>{formatTimestamp(reflection.updatedAt, $locale)}</span>
  </span>
{/snippet}

{#snippet reflectionActions(reflection: Reflection)}
  <button
    type="button"
    class="btn-quiet"
    onclick={() => (editingReflection = reflection)}>{$t("Edit")}</button
  >
  <button
    type="button"
    class="btn-quiet-danger"
    onclick={() => (confirmingReflectionDelete = reflection)}
    >{$t("Delete")}</button
  >
{/snippet}

{#snippet onlyReflectionActions()}
  {#if reflections.length === 1}
    {@const only = reflections[0] as Reflection}
    {@render reflectionMeta(only)}
    {@render reflectionActions(only)}
  {/if}
{/snippet}

{#snippet factCell(row: Fact, column: DataColumn)}
  {#if column.id === "subject"}
    <span
      class="block max-w-[12rem] truncate font-mono text-body font-medium text-ink"
      >{row.pinned ? "★ " : ""}{row.subjectKey}</span
    >
  {:else if column.id === "text"}
    <span
      class="line-clamp-2 min-w-[14rem] whitespace-normal break-words text-ink-body"
      >{row.factText}</span
    >
    <span class="block text-caption text-ink-muted"
      >{row.disabled
        ? $t("Disabled")
        : row.source?.kind === "saved"
          ? $t("Saved directly")
          : row.source?.kind === "correction"
            ? $t("Corrected")
            : row.source
              ? $t("From conversation")
              : $t("Source unavailable")} · {formatTimestamp(
        row.validFrom ?? row.createdAt,
        $locale,
      )}{#if row.invalidAt}
        → {formatTimestamp(row.invalidAt, $locale)}{/if}</span
    >
  {:else if column.id === "importance"}
    <span class="tabular-nums text-ink-muted">{row.importance.toFixed(2)}</span>
  {:else}
    {@const status = factStatus(row)}
    <!-- The status, with when the fact last changed in a muted line under it. -->
    <span class="flex flex-col gap-0.5">
      {#if status.live}
        <span class="status-dot status-dot-success">{status.text}</span>
      {:else}
        <span class="badge-neutral self-start">{status.text}</span>
      {/if}
      <span class="text-caption text-ink-muted" data-testid="fact-updated"
        >{formatTimestamp(row.updatedAt, $locale)}</span
      >
    </span>
  {/if}
{/snippet}

{#snippet factMenu(row: Fact)}
  <button type="button" class="menu-item" onclick={() => (editingFact = row)}
    >{$t("Edit")}</button
  >
  {#if factStatus(row).live}
    <button
      type="button"
      class="menu-item"
      onclick={() => void curate(row, "useful")}>{$t("Mark helpful")}</button
    >
    <button
      type="button"
      class="menu-item"
      onclick={() => void curate(row, "pin")}
      >{row.pinned ? $t("Unpin") : $t("Pin")}</button
    >
  {/if}
  {#if factStatus(row).live || row.disabled}
    <button
      type="button"
      class="menu-item"
      onclick={() => void curate(row, "disable")}
      >{row.disabled ? $t("Restore topic") : $t("Disable topic")}</button
    >
  {/if}
  <div role="separator" class="my-1 border-t border-border-hair"></div>
  <button
    type="button"
    class="menu-item-danger"
    onclick={() => (confirmingFactDelete = row)}>{$t("Delete")}</button
  >
{/snippet}

{#snippet noFacts()}
  {#if facts.length === 0 && !filter.search && filter.status === "active"}
    <EmptyState
      title={$t("No facts yet.")}
      description={$t(
        "Add a fact to teach Helm something useful for future sessions.",
      )}
    />
  {:else}
    <EmptyState
      title={$t("No facts match these filters.")}
      description={$t("Try another status or search term.")}
    />
  {/if}
{/snippet}

<Page
  title={$t("Memory")}
  description={$t("Review and curate what Helm remembers across sessions.")}
  testid="memory-page"
  canvas
>
  {#snippet titleExtra()}
    <button
      type="button"
      class="btn-help"
      class:btn-help-open={showInfo}
      aria-label={$t("What is memory?")}
      aria-expanded={showInfo}
      title={$t("What is memory?")}
      onclick={() => setFlag("help", !showInfo)}
    >
      ?
    </button>
  {/snippet}
  {#snippet secondary()}
    <button
      type="button"
      class="btn-secondary"
      disabled={!me}
      onclick={() => setFlag("settings", true)}
    >
      {$t("Settings")}
    </button>
    <RefreshControl onRefresh={() => load()} />
  {/snippet}

  {#if showInfo}
    <Callout tone="info" title={$t("What Helm remembers")}>
      <p>
        {$t(
          "Facts are small statements Helm can reuse later. Reflections are longer summaries distilled from past work. Memory can carry across sessions, and you can add, edit, or delete it here.",
        )}
      </p>
      <p class="mt-2">
        {$t(
          "Privacy: this page only shows memory for your own key scope. Avoid storing secrets or credentials.",
        )}
      </p>
    </Callout>
  {/if}
  {#if !loading && !disabled}
    {#if error}
      <Callout tone="danger">{error}</Callout>
    {/if}
    {#if notice}
      <Callout tone="success">{notice}</Callout>
    {/if}
  {/if}

  <!-- Canvas + cards: ONE card says whether memory is on and whose it is (the switch, so no
       need to open Settings) with the numbers under it; then the reflections (4) beside the
       facts (8) on a wide page, stacked below it. -->
  <CardGrid testid="memory-grid">
    {#if (me && !disabled) || stats || statsError}
      <Card padding="none" testid="memory-status-card">
        {#if me && !disabled}
          <section
            class="flex flex-wrap items-center gap-x-4 gap-y-2 px-[var(--space-card)] py-4"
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
                  ? $t("Memory is on")
                  : $t("Memory is off")}
                {#if me.memory.mode !== "off"}<span
                    class="badge badge-neutral ml-2 align-middle"
                    >{$t(enumLabel("memoryMode", me.memory.mode))}</span
                  >{/if}
              </p>
              <p class="text-caption text-ink-muted" data-testid="memory-scope">
                {#if sharedPool}
                  {$t(
                    'This memory is shared with other keys in project "{project}".',
                    {
                      project: sharedPool,
                    },
                  )}
                {:else}
                  {$t("This memory is private to this key.")}
                {/if}
              </p>
            </div>
            {#if stats}
              <p
                class="text-caption text-ink-muted"
                data-testid="memory-activity"
              >
                {$t("Last activity")}
                <span class="text-ink-strong"
                  >{formatLatestTimestamp(
                    Object.values(stats.activity),
                    $locale,
                  )}</span
                >
              </p>
            {/if}
          </section>
        {/if}

        {#if me && !loading && !disabled}
          {#key facts}
            <EvidenceSearch />
          {/key}
        {/if}
        {#if stats}
          <div class={me && !disabled ? "border-t border-border-hair" : ""}>
            <StatStrip
              items={statItems}
              variant="cells"
              testid="memory-stats"
            />
          </div>
        {:else if statsError}
          <div class="px-[var(--space-card)] pb-4">
            <Callout tone="danger"
              >{$t("Could not load memory statistics.")}</Callout
            >
          </div>
        {/if}
      </Card>
    {/if}

    {#if loading}
      <Card>
        <p class="text-body text-ink-muted" role="status">{$t("Loading…")}</p>
      </Card>
    {:else if disabled}
      <Card>
        <EmptyState title={$t("Memory is not enabled for this gateway.")} />
      </Card>
    {:else}
      <!-- The summary: its meta and actions sit on the card's heading row when there is one. -->
      <Card
        title={$t("Reflections")}
        actions={reflections.length === 1 ? onlyReflectionActions : undefined}
        span={{ base: 12 }}
        testid="memory-reflections"
      >
        {#if reflections.length === 0}
          <EmptyState title={$t("No reflections yet.")} />
        {:else}
          <!-- Two columns of text once the card is wide, so a short summary is not one thin line
             across the page. -->
          <div class="flex flex-col">
            {#each reflections as reflection (reflection.id)}
              <div
                data-testid="reflection-row"
                class="flex flex-col gap-2 border-t border-border-hair py-4 first:border-t-0 first:pt-0"
              >
                {#if reflections.length > 1}
                  <div
                    class="flex flex-wrap items-center justify-between gap-2"
                  >
                    {@render reflectionMeta(reflection)}
                    <div class="flex items-center gap-1">
                      {@render reflectionActions(reflection)}
                    </div>
                  </div>
                {/if}
                <div class="@min-[64rem]:columns-2 @min-[64rem]:gap-12">
                  {#each reflection.reflectionText.split(/\n{2,}/) as paragraph, at (at)}
                    <p
                      class="mb-3 whitespace-pre-wrap break-inside-avoid break-words text-body leading-6 text-ink-body last:mb-0"
                    >
                      {paragraph}
                    </p>
                  {/each}
                </div>
              </div>
            {/each}
          </div>
        {/if}
        {#if reflectionTotal > reflections.length}
          <button
            type="button"
            class="btn-secondary"
            disabled={paging}
            onclick={() => void nextPage("reflection")}
            >{$t("Load more")}</button
          >
        {/if}
      </Card>

      <!-- The facts: ONE toolbar row, then a table that loads as you scroll. -->
      <Card
        title={$t("Facts")}
        meta={total === 1
          ? $t("1 fact")
          : $t("{count} facts", { count: formatCount(total) })}
        padding="none"
        span={{ base: 12 }}
        testid="memory-facts"
      >
        <div class="px-[var(--space-card)] pb-4">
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
                  placeholder={$t("Search fact text…")}
                  bind:value={searchText}
                  oninput={scheduleSearch}
                />
              </form>
              <label class="flex items-center gap-2 text-body">
                <span class="text-label text-ink-muted">{$t("Status")}</span>
                <Select
                  class="w-40"
                  aria-label={$t("Fact status filter")}
                  value={filter.status}
                  options={statusOptions}
                  onchange={(value) =>
                    setFilter({ ...filter, status: value as FactStatusFilter })}
                />
              </label>
            {/snippet}
            {#snippet end()}
              <button
                type="button"
                data-testid="add-fact"
                class="btn-primary-sm"
                onclick={() => (showAddFact = true)}
              >
                {$t("Add fact")}
              </button>
            {/snippet}
          </Toolbar>
        </div>

        <DataTable
          columns={factColumns}
          rows={facts}
          rowKey={(row) => row.id}
          cell={factCell}
          onRowClick={(row) => (editingFact = row)}
          rowMenu={factMenu}
          rowMenuLabel={$t("More actions")}
          rowMenuTestid={() => "fact-menu"}
          rowTestid={() => "fact-row"}
          onMore={!paging && !moreError && facts.length < total
            ? () => void nextPage("fact")
            : undefined}
          empty={noFacts}
          stackBelow="mid"
          phoneLines
          testid="fact-list"
        />
      </Card>
    {/if}
  </CardGrid>
</Page>

{#if showSettings && me}
  <MemorySettingsDialog
    {me}
    onsaved={onSettingsSaved}
    onclose={() => setFlag("settings", false)}
  />
{/if}

{#if showAddFact}
  <AddFactDialog
    onsaved={onFactCreated}
    onclose={() => (showAddFact = false)}
  />
{/if}

{#if editingFact}
  <EditFactDialog
    fact={editingFact}
    onsaved={onFactSaved}
    onclose={() => (editingFact = null)}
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
  <Modal
    label={$t("Confirm delete")}
    onclose={() => (confirmingFactDelete = null)}
  >
    <h2 class="section-header">{$t("Delete fact")}</h2>
    <p class="mt-2 text-body text-amber-800">
      {$t(
        "Remove only this fact? The source remains and Helm may learn it again. Disable the topic to prevent this.",
      )}
    </p>
    <p class="mt-2 max-w-full whitespace-normal text-body text-ink-body">
      {confirmingFactDelete.factText}
    </p>
    <div class="mt-4 flex justify-end gap-2">
      <button
        type="button"
        class="btn-secondary"
        onclick={() => (confirmingFactDelete = null)}
      >
        {$t("Cancel")}
      </button>
      <button type="button" class="btn-danger" onclick={confirmDeleteFact}
        >{$t("Delete")}</button
      >
    </div>
  </Modal>
{/if}

{#if confirmingReflectionDelete}
  <Modal
    label={$t("Confirm delete")}
    onclose={() => (confirmingReflectionDelete = null)}
  >
    <h2 class="section-header">{$t("Delete reflection")}</h2>
    <p class="mt-2 text-body text-amber-800">
      {#if confirmingReflectionDelete.status === "active"}
        {$t("Remove this reflection? Helm stops using it.")}
      {:else}
        {$t(
          "Permanently remove every archived summary in this scope? Original messages, derived facts and backups are unaffected.",
        )}
      {/if}
    </p>
    <div class="mt-4 flex justify-end gap-2">
      <button
        type="button"
        class="btn-secondary"
        onclick={() => (confirmingReflectionDelete = null)}
      >
        {$t("Cancel")}
      </button>
      <button
        type="button"
        class="btn-danger"
        onclick={confirmDeleteReflection}
      >
        {$t("Delete")}
      </button>
    </div>
  </Modal>
{/if}
