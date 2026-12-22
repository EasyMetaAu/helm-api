<script lang="ts">
  import { REFRESH_STORAGE } from '$lib/refresh';
  import { errorText } from '$lib/errors';
  import {
    RefreshControl,
    Modal,
    Callout,
    Card,
    CardGrid,
    createPagedLoader,
    DataTable,
    type DataColumn,
    Disclosure,
    EmptyState,
    FactGrid,
    InfiniteSentinel,
    MemoryFactsTable,
    type MemoryFactRow,
    MemoryStats,
    MemorySummaryCard,
    Page,
    type PagedState,
    Segmented,
    Toolbar,
  } from '@helm/ui';
  import { goto } from '$app/navigation';
  import { base } from '$app/paths';
  import { page } from '$app/stores';
  import { onDestroy, onMount, untrack } from 'svelte';
  import { listKeys, type ApiKeyView } from '$lib/api/keys.js';
  import {
    deleteFact,
    deleteReflection,
    type Fact,
    type FactCreateResult,
    type FactQuery,
    type FactStatusFilter,
    getMemoryStats,
    listFacts,
    listReflections,
    listScopes,
    type MemoryScope,
    type MemoryStats as MemoryStatsData,
    type Reflection,
    resolveKey,
  } from '$lib/api/memory.js';
  import AddFactDialog from '$lib/components/AddFactDialog.svelte';
  import ConnectMcpDialog from '$lib/components/ConnectMcpDialog.svelte';
  import EditFactDialog from '$lib/components/EditFactDialog.svelte';
  import EditReflectionDialog from '$lib/components/EditReflectionDialog.svelte';
  import { formatNumber, formatTimestamp } from '$lib/format.js';
  import { enumLabel } from '$lib/format/enum-labels.js';
  import { locale, t } from '$lib/i18n';
  import {
    memoryFactsLabels,
    memoryModeWords,
    memoryStatsLabels,
    memorySummaryLabels,
    memoryTraceLabels,
  } from '$lib/memory-labels.js';
  import { memoryOpsRows } from '$lib/memory-ops.js';
  import { memoryRecordName } from '$lib/memory-record.js';
  import {
    type MemoryQuery,
    memorySearch,
    parseMemoryQuery,
    sameScope,
    scopeId,
    scopeParts,
    type SelectedScope,
  } from '$lib/memory-view.js';

  // Memory management (docs/13), as a drill-down with two levels, both in the URL:
  //   /memory                       the list: the numbers, the memory spaces, the keys
  //   /memory?scope=… (or ?key=…)   one memory space: its summary, then its remembered facts
  // There are no list | detail panes: a card opens the space, the breadcrumb comes back.
  // This is a MANAGEMENT surface — it can show replaced / archived / deleted facts (status
  // filter) and soft-deletes (facts → deleted, summaries → archived) so an operator can
  // curate what the gateway remembers. Pure consumer of /admin/api/memory/* (CLAUDE.md
  // Principle 1); the loader seeds the first page of spaces, keys and facts load on demand.
  let {
    data,
  }: {
    data: {
      scopePage: { rows: MemoryScope[]; total: number };
      initialStats?: MemoryStatsData;
    };
  } = $props();

  const initialScopePage = untrack(() => data.scopePage);
  const initialStats = untrack(() => data.initialStats ?? null);

  // ── URL state ────────────────────────────────────────────────────────────────
  // The URL is the one source of truth: everything below reads `query`. A click only asks
  // `goto` for the next URL; a refresh, back/forward and a pasted link arrive the same way.
  const query = $derived(parseMemoryQuery($page.url.searchParams));
  const recordId = $derived(
    query.key !== null
      ? `key:${query.key}`
      : query.scope !== null
        ? `scope:${scopeId(query.scope)}`
        : null,
  );

  function go(next: Partial<MemoryQuery>, replace = false): void {
    const search = memorySearch({ ...query, ...next });
    void goto(search ? `?${search}` : '?', {
      keepFocus: true,
      noScroll: true,
      replaceState: replace,
    });
  }

  /** The real URL of a record page: its card or row is a link (copy it, open it in a new tab). */
  function recordHref(next: Partial<MemoryQuery>): string {
    const search = memorySearch({
      tab: 'scope',
      scope: null,
      key: null,
      search: '',
      status: 'active',
      add: false,
      fact: null,
      ...next,
    });
    return `${base}/memory${search ? `?${search}` : ''}`;
  }

  const num = (value: number): string => formatNumber(value, $locale);
  const when = (iso: string): string => formatTimestamp(iso, $locale);

  // ── Memory spaces (level 1) ──────────────────────────────────────────────────
  const SCOPE_PAGE_SIZE = 50;
  let scopes = $state<MemoryScope[]>(initialScopePage.rows);
  let scopesTotal = $state(initialScopePage.total);
  let loadingScopes = $state(false);
  // The first lines of each space's summary, read lazily (a few at a time) for the cards.
  let previews = $state<Record<string, string>>({});
  const previewRequested = new Set<string>();

  async function loadMoreScopes(): Promise<void> {
    if (loadingScopes || scopes.length >= scopesTotal) return;
    loadingScopes = true;
    try {
      const next = await listScopes({ limit: SCOPE_PAGE_SIZE, offset: scopes.length });
      const seen = new Set(scopes.map(scopeRowKey));
      scopes = [...scopes, ...next.rows.filter((row) => !seen.has(scopeRowKey(row)))];
      scopesTotal = next.total;
    } catch (e) {
      error = errorText(e, $t('Failed to load memory spaces'));
    } finally {
      loadingScopes = false;
    }
  }

  // Counts change when facts are added or removed; the list and the record's counts re-read.
  async function refreshScopes(): Promise<void> {
    try {
      const first = await listScopes({ limit: SCOPE_PAGE_SIZE, offset: 0 });
      scopes = first.rows;
      scopesTotal = first.total;
    } catch (e) {
      error = errorText(e, $t('Failed to load memory spaces'));
    }
  }

  function scopeRowKey(s: MemoryScope): string {
    return scopeId(s);
  }

  // A preview is the first paragraph of a space's current summary. Four at a time, and a
  // failure just leaves the card without a preview.
  async function loadPreviews(rows: MemoryScope[]): Promise<void> {
    const wanted = rows.filter(
      (row) => row.reflectionCount > 0 && !previewRequested.has(scopeRowKey(row)),
    );
    for (const row of wanted) previewRequested.add(scopeRowKey(row));
    const queue = [...wanted];
    const worker = async (): Promise<void> => {
      for (let row = queue.shift(); row !== undefined; row = queue.shift()) {
        try {
          const result = await listReflections({
            ...scopeQuery(row),
            status: 'active',
            limit: 1,
          });
          const text = result.rows[0]?.reflectionText.trim();
          if (text) previews = { ...previews, [scopeRowKey(row)]: text };
        } catch {
          // No preview is fine: the card still opens the space.
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }

  $effect(() => {
    const rows = scopes;
    untrack(() => void loadPreviews(rows));
  });

  // ── Keys (level 1, below the spaces; also the name of a key's page) ──────────
  let keys = $state<ApiKeyView[]>([]);
  let keysLoaded = $state(false);
  let loadingKeys = $state(false);

  async function loadKeyList(): Promise<void> {
    if (keysLoaded || loadingKeys) return;
    loadingKeys = true;
    try {
      keys = await listKeys();
      keysLoaded = true;
    } catch (e) {
      error = errorText(e, $t('Failed to load keys'));
    } finally {
      loadingKeys = false;
    }
  }

  function keyName(k: ApiKeyView): string {
    return k.name && k.name.length > 0 ? k.name : k.prefix;
  }

  // Keys with memory on come first; the order inside each group is the server's.
  const sortedKeys = $derived([
    ...keys.filter((k) => k.memory_mode !== 'off'),
    ...keys.filter((k) => k.memory_mode === 'off'),
  ]);

  // ── Numbers and operating details ────────────────────────────────────────────
  let error = $state<string | null>(null);
  let statsError = $state<string | null>(null);
  // Neutral feedback — "fact added" / "already existed". Cleared when a new record opens and
  // after a few seconds.
  let notice = $state<string | null>(null);
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  const NOTICE_MS = 6000;
  function say(text: string | null): void {
    if (noticeTimer !== null) clearTimeout(noticeTimer);
    noticeTimer = null;
    notice = text;
    if (text !== null) noticeTimer = setTimeout(() => (notice = null), NOTICE_MS);
  }
  onDestroy(() => {
    if (noticeTimer !== null) clearTimeout(noticeTimer);
  });
  let stats = $state<MemoryStatsData | null>(initialStats);

  // The operating details are for when something looks wrong; browsing is the main job, so
  // they start folded. The choice is remembered on this browser.
  const STATUS_OPEN_KEY = 'helm.memory.status-open';
  function readStatusOpen(): boolean {
    try {
      return localStorage.getItem(STATUS_OPEN_KEY) === '1';
    } catch {
      return false;
    }
  }
  let statusOpen = $state<boolean>(readStatusOpen());
  $effect(() => {
    const open = statusOpen;
    if (untrack(readStatusOpen) === open) return;
    try {
      localStorage.setItem(STATUS_OPEN_KEY, open ? '1' : '0');
    } catch {
      // Remembering the choice is optional; the toggle still works for this visit.
    }
  });

  const ops = $derived.by(() => {
    if (stats === null) return null;
    const trace = memoryTraceLabels($t);
    return memoryOpsRows(stats, {
      tr: $t,
      formatNumber: num,
      formatTime: when,
      reasonText: (reason) => trace.reasons[reason] ?? reason,
      jobWord: (type, status) =>
        `${$t(enumLabel('memoryJobType', type))} · ${$t(enumLabel('memoryJobStatus', status))}`,
    });
  });

  async function loadStats(scope: SelectedScope | null = selected): Promise<void> {
    statsError = null;
    try {
      stats = await getMemoryStats(scope === null ? {} : scopeQuery(scope));
    } catch (e) {
      statsError = errorText(e, $t('Failed to load memory numbers'));
    }
  }

  // ── The open record (level 2) ────────────────────────────────────────────────
  // accountId + project/resource/thread together address one memory space.
  let selected = $state<SelectedScope | null>(null);

  // Shared scope→query mapping. A null level is OMITTED (the server treats a missing
  // param as "no filter at that level"), so an account-wide scope (all null) lists every
  // fact under the account.
  function scopeQuery(s: SelectedScope): FactQuery {
    const q: FactQuery = { accountId: s.accountId };
    if (s.projectId !== null) q.projectId = s.projectId;
    if (s.resourceId !== null) q.resourceId = s.resourceId;
    if (s.threadId !== null) q.threadId = s.threadId;
    return q;
  }

  // The space the page is about before (or without) a resolve: the URL's own, or the key's
  // resolved one.
  const recordScope = $derived(query.scope ?? selected);

  const recordTitle = $derived.by(() => {
    if (query.key !== null) {
      const k = keys.find((item) => item.key_id === query.key);
      return k ? keyName(k) : query.key;
    }
    const scope = query.scope;
    if (scope !== null) return scope.projectId ?? $t('Whole account');
    return '';
  });

  // The header breadcrumb ("Memory › agentcrew") reads the name from here while a record is open.
  $effect(() => {
    memoryRecordName.set(recordId === null ? null : recordTitle || null);
  });
  onDestroy(() => memoryRecordName.set(null));

  // Counts for the heading line: the space's row when the list has it, otherwise what the
  // space's own numbers say.
  const recordFactCount = $derived.by(() => {
    if (selected === null) return null;
    const row = scopes.find((item) => sameScope(item, selected as SelectedScope));
    if (row) return row.factCount;
    return stats === null ? null : stats.storage.activeFacts;
  });

  function partLabel(kind: 'project' | 'resource' | 'thread'): string {
    return kind === 'project' ? $t('Project') : kind === 'resource' ? $t('Resource') : $t('Thread');
  }

  let reflections = $state<Reflection[]>([]);
  let loadingReflections = $state<boolean>(false);

  async function loadReflections(scope: SelectedScope | null = selected): Promise<void> {
    if (scope === null) return;
    loadingReflections = true;
    try {
      const result = await listReflections({ ...scopeQuery(scope), status: 'all' });
      if (selected !== null && !sameScope(selected, scope)) return;
      reflections = result.rows;
    } catch (e) {
      error = errorText(e, $t('Failed to load the summary'));
    } finally {
      loadingReflections = false;
    }
  }

  // Facts: loaded a batch at a time as the table scrolls. Any change to the filters or the
  // data starts again from the top.
  const FACT_BATCH_SIZE = 25;
  let factsState = $state<PagedState<Fact>>({
    items: [],
    total: null,
    loading: false,
    error: false,
    done: false,
  });
  let activeFactQuery: { scope: SelectedScope; status: FactStatusFilter; search: string } | null =
    null;

  const factsLoader = createPagedLoader<Fact>({
    pageSize: FACT_BATCH_SIZE,
    key: (f) => f.id,
    onChange: (s) => (factsState = s),
    fetchPage: async (pageNumber, pageSize) => {
      const q = activeFactQuery;
      if (q === null) return { items: [], total: 0 };
      const result = await listFacts({
        ...scopeQuery(q.scope),
        status: q.status,
        ...(q.search ? { search: q.search } : {}),
        limit: pageSize,
        offset: (pageNumber - 1) * pageSize,
      });
      return { items: result.rows, total: result.total };
    },
  });

  function reloadFacts(scope: SelectedScope | null = selected): Promise<void> {
    if (scope === null) return Promise.resolve();
    activeFactQuery = { scope, status: query.status, search: query.search };
    return factsLoader.reset();
  }

  let recordToken = 0;
  let loadedRecord: string | null = null;
  let loadedFilters = '';

  async function openRecord(q: MemoryQuery): Promise<void> {
    const token = ++recordToken;
    error = null;
    say(null);
    selected = null;
    reflections = [];
    factsState = { items: [], total: null, loading: true, error: false, done: false };
    let scope: SelectedScope;
    if (q.key !== null) {
      try {
        const resolved = await resolveKey(q.key);
        scope = {
          accountId: resolved.accountId,
          projectId: resolved.projectId,
          resourceId: null,
          threadId: null,
        };
      } catch (e) {
        if (token !== recordToken) return;
        factsState = { items: [], total: 0, loading: false, error: false, done: true };
        error = errorText(e, $t('Failed to resolve key'));
        return;
      }
    } else if (q.scope !== null) {
      scope = q.scope;
    } else {
      return;
    }
    if (token !== recordToken) return;
    selected = scope;
    await Promise.all([reloadFacts(scope), loadReflections(scope), loadStats(scope)]);
  }

  function closeRecord(): void {
    recordToken += 1;
    selected = null;
    reflections = [];
    error = null;
    say(null);
    activeFactQuery = null;
    factsState = { items: [], total: null, loading: false, error: false, done: false };
    void loadStats(null);
    void refreshScopes();
  }

  $effect(() => {
    const id = recordId;
    const filters = `${query.status}\u0000${query.search}`;
    untrack(() => {
      if (id !== loadedRecord) {
        const wasOpen = loadedRecord !== null;
        loadedRecord = id;
        loadedFilters = filters;
        if (id === null) {
          if (wasOpen) closeRecord();
        } else {
          void openRecord(query);
        }
      } else if (id !== null && filters !== loadedFilters) {
        loadedFilters = filters;
        void reloadFacts();
      }
    });
  });

  // ── Facts toolbar ────────────────────────────────────────────────────────────
  // Typing searches after a short pause; Enter searches now. The text lives in the URL
  // (`?q=`, replacing the entry so back does not step through every keystroke).
  const SEARCH_DELAY_MS = 300;
  let searchText = $state<string>(untrack(() => query.search));
  let searchTimer: ReturnType<typeof setTimeout> | null = null;

  function commitSearch(): void {
    if (searchTimer !== null) clearTimeout(searchTimer);
    searchTimer = null;
    const text = searchText.trim();
    if (text !== query.search) go({ search: text }, true);
  }
  function scheduleSearch(): void {
    if (searchTimer !== null) clearTimeout(searchTimer);
    searchTimer = setTimeout(commitSearch, SEARCH_DELAY_MS);
  }
  $effect(() => {
    const fromUrl = query.search;
    untrack(() => {
      if (searchText.trim() !== fromUrl) searchText = fromUrl;
    });
  });
  onDestroy(() => {
    if (searchTimer !== null) clearTimeout(searchTimer);
  });

  const statusOptions = $derived<Array<{ value: FactStatusFilter; label: string }>>([
    { value: 'active', label: $t('Active') },
    { value: 'superseded', label: $t('Replaced') },
    { value: 'archived', label: $t('Archived') },
    { value: 'pruned', label: $t('Deleted') },
    { value: 'all', label: $t('All') },
  ]);

  // ── Dialogs and row actions ──────────────────────────────────────────────────
  // The add and edit dialogs are part of the URL (?add=1, ?fact=<id>), so a refresh, back
  // and a copied link bring the same dialog back. The edit dialog needs the fact itself: it
  // is read from the loaded rows, and more batches are fetched (a few) when it is further down.
  const FACT_SEARCH_BATCHES = 8;
  const editingFact = $derived(
    query.fact === null ? null : (factsState.items.find((f) => f.id === query.fact) ?? null),
  );
  $effect(() => {
    const id = query.fact;
    if (id === null) return;
    const snapshot = factsState;
    untrack(() => {
      if (snapshot.total === null && !snapshot.error) return; // still loading the first batch
      if (snapshot.items.some((f) => f.id === id) || snapshot.loading) return;
      if (
        snapshot.done ||
        snapshot.error ||
        snapshot.items.length >= FACT_SEARCH_BATCHES * FACT_BATCH_SIZE
      ) {
        go({ fact: null }, true); // not found: drop the dead link instead of showing nothing
        return;
      }
      void factsLoader.loadMore();
    });
  });

  let showMcp = $state<boolean>(false);
  let editingReflection = $state<Reflection | null>(null);
  let confirmingFactDelete = $state<Fact | null>(null);
  let confirmingReflectionDelete = $state<Reflection | null>(null);

  // A dialog opened from this page adds a history entry, so Back closes it, and closing it
  // takes that same step back (no duplicate entry). A dialog restored from a link or a reload
  // has nothing to step back to, so its URL is replaced instead.
  let dialogPushed = false;
  function openDialog(next: Partial<MemoryQuery>): void {
    dialogPushed = true;
    go(next);
  }
  function closeDialog(next: Partial<MemoryQuery>): void {
    if (dialogPushed) {
      dialogPushed = false;
      history.back();
    } else go(next, true);
  }
  $effect(() => {
    if (!query.add && query.fact === null) dialogPushed = false;
  });

  function startEditFact(row: MemoryFactRow): void {
    error = null;
    openDialog({ fact: row.id, add: false });
  }

  // Counts shown on the list and the record page changed; the facts reload from the top.
  function afterFactsChanged(): void {
    void reloadFacts();
    void loadStats();
    void refreshScopes();
  }

  function onFactSaved(): void {
    closeDialog({ fact: null });
    // The status filter may now exclude the edited row — reload to reflect it.
    afterFactsChanged();
  }

  // After adding a fact: close, jump to the live view so the new row is visible, and say what
  // reconciliation did — a re-added identical fact is a no-op (deduped), and a same-subject add
  // replaces the older one.
  function onFactCreated(result: FactCreateResult): void {
    error = null;
    say(
      result.deduped
        ? $t('That fact already exists — no duplicate was created.')
        : result.superseded.length > 0
          ? $t('Fact added — it replaced an older fact on the same subject.')
          : $t('Fact added.'),
    );
    // The URL change closes the dialog and reloads the list through the filters effect.
    const live = query.status === 'active' && query.search === '';
    if (live) closeDialog({ add: false });
    else go({ add: false, status: 'active', search: '' }, true);
    if (live) afterFactsChanged();
    else {
      void loadStats();
      void refreshScopes();
    }
  }

  function startEditReflection(r: { id: string }): void {
    error = null;
    editingReflection = reflections.find((item) => item.id === r.id) ?? null;
  }

  function onReflectionSaved(updated: Reflection): void {
    reflections = reflections.map((r) => (r.id === updated.id ? updated : r));
    editingReflection = null;
    void loadStats();
  }

  function askDeleteFact(f: Fact): void {
    error = null;
    confirmingFactDelete = f;
  }

  async function confirmDeleteFact(): Promise<void> {
    const f = confirmingFactDelete;
    if (f === null) return;
    error = null;
    try {
      await deleteFact(f.id);
      confirmingFactDelete = null;
      afterFactsChanged();
    } catch (e) {
      error = errorText(e, $t('Failed to delete fact'));
    }
  }

  function askDeleteReflection(r: { id: string }): void {
    error = null;
    confirmingReflectionDelete = reflections.find((item) => item.id === r.id) ?? null;
  }

  async function confirmDeleteReflection(): Promise<void> {
    const r = confirmingReflectionDelete;
    if (r === null) return;
    error = null;
    try {
      await deleteReflection(r.id, r.status === 'archived');
      confirmingReflectionDelete = null;
      await Promise.all([loadReflections(), loadStats()]);
      void refreshScopes();
    } catch (e) {
      error = errorText(e, $t('Failed to delete summary'));
    }
  }

  // First paint: the loader already seeded the spaces and the numbers; a record page loads
  // through the URL effect above. An old ?tab=key link scrolls to the keys.
  onMount(() => {
    if (initialStats === null) void loadStats(null);
    void loadKeyList();
    if (query.tab === 'key' && query.key === null) {
      document.getElementById('memory-keys')?.scrollIntoView({ block: 'start' });
    }
  });

  // ── Tables ───────────────────────────────────────────────────────────────────
  const keyColumns = $derived<DataColumn[]>([
    { id: 'key', header: $t('Key'), primary: true },
    { id: 'mode', header: $t('Memory mode'), width: 'fit' },
    { id: 'space', header: $t('Memory space'), hideBelow: '40rem' },
  ]);

  const factRows = $derived<MemoryFactRow[]>(
    factsState.items.map((f) => ({
      id: f.id,
      subject: f.subjectKey,
      text: f.factText,
      importance: f.importance,
      status: f.status,
      superseded: f.status === 'active' && f.expiredAt !== null,
      at: f.updatedAt,
    })),
  );

  const factsMeta = $derived(
    factsState.total === null
      ? undefined
      : factsState.total === 1
        ? $t('1 fact')
        : $t('{count} facts', { count: num(factsState.total) }),
  );

  function spaceMeta(row: MemoryScope): string {
    return [
      row.resourceId !== null ? `${$t('Resource')} ${row.resourceId}` : null,
      row.threadId !== null ? `${$t('Thread')} ${row.threadId}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
  }

  function spaceFooter(row: MemoryScope): string {
    const facts = $t('{count} facts', { count: num(row.factCount) });
    return row.lastUpdated
      ? $t('{facts} · last learned {time}', { facts, time: when(row.lastUpdated) })
      : facts;
  }

  const spacesMeta = $derived(
    scopesTotal === 1 ? $t('1 space') : $t('{count} spaces', { count: num(scopesTotal) }),
  );
</script>

{#snippet mcpButton()}
  <button type="button" class="btn-secondary" onclick={() => (showMcp = true)}
    >{$t('Connect via MCP')}</button
  >
{/snippet}

{#snippet refreshButton()}
  <RefreshControl {...REFRESH_STORAGE} onRefresh={() => loadStats()} />
{/snippet}

{#snippet recordMeta()}
  <span data-testid="memory-record-meta" class="flex flex-wrap items-center gap-x-3 gap-y-1">
    {#if recordScope}
      {#each scopeParts(recordScope) as part (part.kind)}
        <span>{partLabel(part.kind)} <span class="text-ink-strong">{part.value}</span></span>
      {:else}
        <span>{$t('Whole account')}</span>
      {/each}
    {/if}
    {#if recordFactCount !== null}
      <span class="tabular-nums">{$t('{count} facts', { count: num(recordFactCount) })}</span>
    {/if}
  </span>
{/snippet}

{#snippet keyCell(row: ApiKeyView, column: DataColumn)}
  {#if column.id === 'key'}
    <span class="flex min-w-0 flex-col">
      <span class="flex flex-wrap items-center gap-2">
        <span>{keyName(row)}</span>
        {#if row.disabled}<span class="badge-neutral">{$t('Disabled')}</span>{/if}
      </span>
      {#if row.name && row.name.length > 0}
        <span class="truncate font-mono text-caption font-normal text-ink-muted">{row.prefix}</span>
      {/if}
    </span>
  {:else if column.id === 'mode'}
    {@const words = memoryModeWords($t)}
    {#if row.memory_mode === 'off'}
      <span class="text-ink-muted">{words.off}</span>
    {:else}
      <span class={row.memory_mode === 'inject' ? 'badge-info' : 'badge-neutral'}
        >{words[row.memory_mode]}</span
      >
    {/if}
  {:else}
    <span class="text-ink-muted">{row.memory_project_id ?? $t('Only this key')}</span>
  {/if}
{/snippet}

{#snippet factMenu(row: MemoryFactRow)}
  <button type="button" class="menu-item" onclick={() => startEditFact(row)}>{$t('Edit')}</button>
  <div role="separator" class="my-1 border-t border-border-hair"></div>
  <button
    type="button"
    class="menu-item-danger"
    onclick={() => {
      const fact = factsState.items.find((f) => f.id === row.id);
      if (fact) askDeleteFact(fact);
    }}>{$t('Delete')}</button
  >
{/snippet}

{#snippet noFacts()}
  <EmptyState title={$t('No facts match this view.')} />
{/snippet}

{#snippet noKeys()}
  <EmptyState title={$t('No keys yet.')} />
{/snippet}

{#snippet notices()}
  {#if error}
    <Callout tone="danger">{error}</Callout>
  {/if}
  {#if notice}
    <Callout tone="success">{notice}</Callout>
  {/if}
  {#if statsError}
    <Callout tone="danger">{statsError}</Callout>
  {/if}
{/snippet}

{#snippet numbers(scope: boolean)}
  <Card
    title={$t('Overview')}
    actions={refreshButton}
    padding="none"
    testid={scope ? 'memory-record-stats' : 'memory-stats'}
  >
    {#if stats}
      <MemoryStats
        {stats}
        labels={memoryStatsLabels($t)}
        formatNumber={num}
        formatTime={when}
        testid="memory-stat-strip"
      />
    {:else if !statsError}
      <p class="px-[var(--space-card)] py-4 text-body text-ink-muted" role="status">
        {$t('Loading…')}
      </p>
    {/if}
  </Card>
{/snippet}

{#if recordId === null}
  <Page
    title={$t('Memory')}
    description={$t(
      'The facts Helm has noted from conversations, and a summary of each project. Keys with memory on use them in later requests.',
    )}
    secondary={mcpButton}
    testid="memory-list"
    canvas
  >
    {@render notices()}
    <CardGrid testid="memory-grid">
      {@render numbers(false)}
    </CardGrid>

    <CardGrid label={$t('Memory spaces')} meta={spacesMeta} testid="memory-spaces">
      {#each scopes as row (scopeRowKey(row))}
        <Card span={{ base: 12, md: 6, lg: 4, xl: 3 }} testid="scope-row">
          <div class="flex h-full flex-col gap-2">
            <a
              class="card-link"
              data-testid="scope-link"
              href={recordHref({
                scope: {
                  accountId: row.accountId,
                  projectId: row.projectId,
                  resourceId: row.resourceId,
                  threadId: row.threadId,
                },
              })}>{row.projectId ?? $t('Whole account')}</a
            >
            {#if spaceMeta(row)}
              <p class="text-caption text-ink-muted [overflow-wrap:anywhere]">{spaceMeta(row)}</p>
            {/if}
            {#if previews[scopeRowKey(row)]}
              <p class="line-clamp-3 text-body text-ink-muted" data-testid="scope-preview">
                {previews[scopeRowKey(row)]}
              </p>
            {/if}
            <p class="mt-auto pt-1 text-caption text-ink-muted">{spaceFooter(row)}</p>
          </div>
        </Card>
      {:else}
        <Card testid="scope-empty">
          <EmptyState
            title={$t('No memory yet.')}
            description={$t(
              'Once a key has memory on, Helm notes facts from its conversations as they happen.',
            )}
          />
        </Card>
      {/each}
    </CardGrid>
    {#if scopes.length < scopesTotal}
      <InfiniteSentinel onvisible={() => void loadMoreScopes()} watch={scopes.length} />
    {/if}

    <div id="memory-keys" class="scroll-mt-16">
      <CardGrid label={$t('Keys')} testid="memory-keys">
        <Card padding="none" testid="memory-key-card">
          {#if loadingKeys && keys.length === 0}
            <p class="px-[var(--space-card)] py-4 text-body text-ink-muted" role="status">
              {$t('Loading…')}
            </p>
          {:else}
            <DataTable
              columns={keyColumns}
              rows={sortedKeys}
              rowKey={(row) => row.key_id}
              rowHref={(row) => recordHref({ tab: 'key', key: row.key_id })}
              cell={keyCell}
              rowTestid={() => 'key-row'}
              empty={noKeys}
              stackBelow="compact"
              testid="key-list"
            />
          {/if}
        </Card>
      </CardGrid>
    </div>

    <CardGrid testid="memory-ops-grid">
      <Card padding="none" testid="memory-ops">
        <Disclosure
          kind="advanced"
          label={$t('Operating details (for troubleshooting)')}
          bind:open={statusOpen}
          testid="memory-status-details"
          triggerTestid="memory-status-toggle"
        >
          {#if ops}
            <div class="flex flex-col gap-5 px-1 py-2">
              <FactGrid items={ops.facts} min="22rem" />
              {#if ops.reasons.length > 0}
                <div class="flex flex-col gap-1">
                  <p class="text-label text-ink-muted">{$t('Why memory was not used')}</p>
                  <FactGrid items={ops.reasons} layout="rows" />
                </div>
              {/if}
              <div class="flex flex-col gap-1">
                <p class="text-label text-ink-muted">{$t('Background jobs')}</p>
                {#if ops.jobs.length === 0}
                  <p class="text-body text-ink-muted">{$t('None right now.')}</p>
                {:else}
                  <FactGrid items={ops.jobs} layout="rows" />
                {/if}
              </div>
            </div>
          {:else}
            <p class="px-1 py-2 text-body text-ink-muted">{$t('Loading…')}</p>
          {/if}
        </Disclosure>
      </Card>
    </CardGrid>
  </Page>
{:else}
  <Page title={recordTitle} meta={recordMeta} testid="memory-record" canvas>
    {@render notices()}
    <CardGrid testid="memory-record-grid">
      {@render numbers(true)}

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
        onEdit={startEditReflection}
        onDelete={askDeleteReflection}
        showPrevious={query.status === 'all'}
        loading={loadingReflections}
        testid="memory-reflections"
      />

      <!-- The facts (the atomic detail): ONE toolbar row, then a table that loads as you scroll. -->
      <Card title={$t('Remembered facts')} meta={factsMeta} padding="none" testid="memory-facts">
        <div class="border-b border-border-hair px-[var(--space-card)] py-3">
          <Toolbar
            activeCount={(query.search ? 1 : 0) + (query.status !== 'active' ? 1 : 0)}
            filtersLabel={$t('Filters')}
            closeLabel={$t('Close')}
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
                  aria-label={$t('Search facts')}
                  placeholder={$t('Search fact text or subject')}
                  bind:value={searchText}
                  oninput={scheduleSearch}
                />
              </form>
              <Segmented
                label={$t('Fact status filter')}
                value={query.status}
                options={statusOptions}
                onchange={(value) => go({ status: value }, true)}
              />
            {/snippet}
            {#snippet end()}
              <button
                type="button"
                data-testid="add-fact"
                class="btn-primary-sm"
                onclick={() => {
                  say(null);
                  openDialog({ add: true, fact: null });
                }}>{$t('Add fact')}</button
              >
            {/snippet}
          </Toolbar>
        </div>

        {#if factsState.total === null && !factsState.error}
          <p class="px-[var(--space-card)] py-4 text-body text-ink-muted" role="status">
            {$t('Loading…')}
          </p>
        {:else}
          <MemoryFactsTable
            rows={factRows}
            statusFilter={query.status}
            labels={memoryFactsLabels($t)}
            formatTime={when}
            onOpen={startEditFact}
            rowMenu={factMenu}
            onMore={factsState.done || factsState.error
              ? undefined
              : () => void factsLoader.loadMore()}
            loading={factsState.loading}
            empty={noFacts}
            testid="fact-list"
          />
          {#if factsState.loading && factsState.items.length > 0}
            <p class="px-[var(--space-card)] py-3 text-caption text-ink-muted" role="status">
              {$t('Loading…')}
            </p>
          {/if}
        {/if}
        {#if factsState.error}
          <div
            class="flex items-center gap-3 px-[var(--space-card)] py-3"
            data-testid="facts-error"
          >
            <Callout tone="danger">{$t('Failed to load facts')}</Callout>
            <button type="button" class="btn-secondary" onclick={() => void factsLoader.retry()}
              >{$t('Retry')}</button
            >
          </div>
        {/if}
      </Card>
    </CardGrid>
  </Page>
{/if}

{#if showMcp}
  <ConnectMcpDialog onclose={() => (showMcp = false)} />
{/if}

{#if query.add && selected !== null}
  <AddFactDialog
    scope={selected}
    onsaved={onFactCreated}
    onclose={() => closeDialog({ add: false })}
  />
{/if}

{#if editingFact}
  <EditFactDialog
    fact={editingFact}
    onsaved={onFactSaved}
    onclose={() => closeDialog({ fact: null })}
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
  <Modal closeLabel={$t('Close')} label={$t('Confirm delete')} onclose={() => (confirmingFactDelete = null)}>
    <h2 class="section-header">{$t('Delete this fact?')}</h2>
    <p class="mt-2 text-body text-amber-800">
      {$t(
        'Only this fact is removed. The conversation it came from stays, so Helm may learn it again.',
      )}
    </p>
    <p class="mt-2 max-w-full whitespace-normal text-body text-ink-body">
      {confirmingFactDelete.factText}
    </p>
    <div class="mt-4 flex justify-end gap-2">
      <button type="button" class="btn-secondary" onclick={() => (confirmingFactDelete = null)}
        >{$t('Cancel')}</button
      >
      <button type="button" class="btn-danger" onclick={confirmDeleteFact}>{$t('Delete')}</button>
    </div>
  </Modal>
{/if}

{#if confirmingReflectionDelete}
  <Modal closeLabel={$t('Close')} label={$t('Confirm delete')} onclose={() => (confirmingReflectionDelete = null)}>
    <h2 class="section-header">{$t('Delete this summary?')}</h2>
    <p class="mt-2 text-body text-amber-800">
      {#if confirmingReflectionDelete.status === 'active'}
        {$t('Helm stops using this summary. It is archived, not erased.')}
      {:else}
        {$t(
          'Every earlier version of this summary is removed for good. The conversations and facts are not affected.',
        )}
      {/if}
    </p>
    <div class="mt-4 flex justify-end gap-2">
      <button
        type="button"
        class="btn-secondary"
        onclick={() => (confirmingReflectionDelete = null)}>{$t('Cancel')}</button
      >
      <button type="button" class="btn-danger" onclick={confirmDeleteReflection}
        >{$t('Delete')}</button
      >
    </div>
  </Modal>
{/if}
