<script lang="ts">
  import { REFRESH_STORAGE } from '$lib/refresh';
  import { errorText } from '$lib/errors';
  import {
    RefreshControl,
    Callout,
    Card,
    CardGrid,
    createPagedLoader,
    readPageWindow,
    DataTable,
    type DataColumn,
    Disclosure,
    EmptyState,
    FactGrid,
    InfiniteSentinel,
    MemoryConfirmDelete,
    MemoryFactsTable,
    type MemoryFactRow,
    MemoryStats,
    MemorySummaryCard,
    Page,
    type PagedState,
    Segmented,
    SkeletonRows,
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
    memoryDeleteLabels,
    memoryFactsLabels,
    memoryModeWords,
    memoryStatsLabels,
    memorySummaryLabels,
    memoryTraceLabels,
  } from '$lib/memory-labels.js';
  import { memoryOpsGroups } from '$lib/memory-ops.js';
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
  // There are no list | detail panes: a row opens the space, the breadcrumb comes back.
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

  /** The real URL of a record page: its row is a link (copy it, open it in a new tab). */
  function recordHref(next: Partial<MemoryQuery>): string {
    const search = memorySearch({
      tab: 'scope',
      scope: null,
      key: null,
      search: '',
      status: 'active',
      add: false,
      fact: null,
      keys: 'on',
      mcp: null,
      ...next,
    });
    return `${base}/memory${search ? `?${search}` : ''}`;
  }

  const num = (value: number): string => formatNumber(value, $locale);
  /** A time for people: no seconds. The facts table keeps the full time in a tooltip. */
  const when = (iso: string): string => formatTimestamp(iso, $locale, { seconds: false });
  const whenFull = (iso: string): string => formatTimestamp(iso, $locale);

  // ── Memory spaces (level 1) ──────────────────────────────────────────────────
  const SCOPE_PAGE_SIZE = 50;
  // The most rows one read may ask for (the server's cap): a refresh re-reads what is on
  // screen in as few requests as possible.
  const MAX_PAGE_SIZE = 200;
  let scopes = $state<MemoryScope[]>(initialScopePage.rows);
  let scopesTotal = $state(initialScopePage.total);
  let loadingScopes = $state(false);
  // The first lines of each space's summary, read lazily (a few at a time) for the rows.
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
    const before = scopes;
    try {
      const { items, total } = await readPageWindow(
        Math.max(SCOPE_PAGE_SIZE, before.length),
        MAX_PAGE_SIZE,
        async (page, limit) => {
          const result = await listScopes({ limit, offset: (page - 1) * limit });
          return { items: result.rows, total: result.total };
        },
        scopeRowKey,
      );
      // Scrolling appended another batch meanwhile: keep it, the next refresh catches up.
      if (scopes !== before) return;
      scopes = items;
      scopesTotal = total;
    } catch (e) {
      error = errorText(e, $t('Failed to load memory spaces'));
    }
  }

  function scopeRowKey(s: MemoryScope): string {
    return scopeId(s);
  }

  // A preview is the first paragraph of a space's current summary. Four at a time, and a
  // failure just leaves the row without a preview.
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
          // No preview is fine: the row still opens the space.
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
  let keysFailed = $state(false);
  let loadingKeys = $state(false);

  async function loadKeyList(force = false): Promise<void> {
    if ((keysLoaded && !force) || loadingKeys) return;
    loadingKeys = true;
    keysFailed = false;
    try {
      keys = await listKeys();
      keysLoaded = true;
    } catch {
      // A list that did not load is not an empty list: say so, next to a retry.
      keysFailed = !keysLoaded;
      if (keysLoaded) error = $t('The keys could not be loaded.');
    } finally {
      loadingKeys = false;
    }
  }

  function keyName(k: ApiKeyView): string {
    return k.name && k.name.length > 0 ? k.name : k.prefix;
  }

  // Keys with memory on come first; the order inside each group is the server's. By default
  // only those are listed: the rest say "Memory off" row after row and tell nothing.
  const sortedKeys = $derived([
    ...keys.filter((k) => k.memory_mode !== 'off'),
    ...keys.filter((k) => k.memory_mode === 'off'),
  ]);
  const keysOnCount = $derived(keys.filter((k) => k.memory_mode !== 'off').length);
  const shownKeys = $derived(
    query.keys === 'all' ? sortedKeys : sortedKeys.filter((k) => k.memory_mode !== 'off'),
  );
  const keysSwitchOptions = $derived([
    { value: 'on' as const, label: $t('Turned on {count}', { count: num(keysOnCount) }) },
    { value: 'all' as const, label: $t('All {count}', { count: num(keys.length) }) },
  ]);

  // ── Numbers and operating details ────────────────────────────────────────────
  let error = $state<string | null>(null);
  let statsFailed = $state(false);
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

  // Titled groups; a group with nothing to say is left out.
  const opsGroups = $derived.by(() => {
    if (stats === null) return null;
    const trace = memoryTraceLabels($t);
    return memoryOpsGroups(stats, {
      tr: $t,
      formatNumber: num,
      formatTime: when,
      reasonText: (reason) => trace.reasons[reason] ?? reason,
      jobWord: (type, status) =>
        `${$t(enumLabel('memoryJobType', type))} · ${$t(enumLabel('memoryJobStatus', status))}`,
    }).filter((group) => group.rows.length > 0 || group.note !== undefined);
  });

  async function loadStats(scope: SelectedScope | null = selected): Promise<void> {
    const token = recordToken;
    // Numbers already on screen stay there until the new ones arrive.
    if (stats === null) statsFailed = false;
    try {
      const next = await getMemoryStats(scope === null ? {} : scopeQuery(scope));
      if (token !== recordToken) return;
      stats = next;
      statsFailed = false;
    } catch {
      if (token === recordToken) statsFailed = true;
    }
  }

  // ── The open record (level 2) ────────────────────────────────────────────────
  // accountId + project/resource/thread together address one memory space.
  let selected = $state<SelectedScope | null>(null);
  // The record has finished its first load (so "nothing here" is a fact, not a guess) and the
  // key it was opened by did not resolve.
  let recordReady = $state(false);
  let keyUnknown = $state(false);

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

  function partLabel(kind: 'project' | 'resource' | 'thread'): string {
    return kind === 'project' ? $t('Project') : kind === 'resource' ? $t('Resource') : $t('Thread');
  }

  // The line under the title says only what the title does not: the resource and the
  // conversation a space is narrowed to, or the project a key writes to. A title that is the
  // project name never prints the project again.
  const recordMetaParts = $derived(
    recordScope === null
      ? []
      : scopeParts(recordScope).filter(
          (part) => !(part.kind === 'project' && part.value === recordTitle),
        ),
  );

  let reflections = $state<Reflection[]>([]);
  let loadingReflections = $state<boolean>(false);

  let reflectionsFailed = $state(false);

  async function loadReflections(scope: SelectedScope | null = selected): Promise<void> {
    if (scope === null) return;
    const token = recordToken;
    const failedText = $t('The summary could not be loaded.');
    // Only a card with nothing to show yet draws the grey shapes; a refresh keeps the summary.
    const firstLoad = !recordReady || reflectionsFailed;
    if (firstLoad) {
      loadingReflections = true;
      reflectionsFailed = false;
    }
    try {
      const result = await listReflections({ ...scopeQuery(scope), status: 'all' });
      if (token !== recordToken) return;
      reflections = result.rows;
      if (error === failedText) error = null;
    } catch {
      if (token !== recordToken) return;
      // "No summary yet" would be a claim about data that did not load.
      if (firstLoad) reflectionsFailed = true;
      else error = failedText;
    } finally {
      if (token === recordToken) loadingReflections = false;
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
    // A read that ends after its record was closed has nothing to update.
    onChange: (s) => {
      if (activeFactQuery !== null) factsState = s;
    },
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

  // Nothing at all lives behind this address (a mistyped or stale link): say so instead of
  // showing a page of empty cards.
  const notFound = $derived(
    recordReady &&
      (keyUnknown ||
        (query.key === null &&
          query.scope !== null &&
          query.status === 'active' &&
          query.search === '' &&
          factsState.total === 0 &&
          reflections.length === 0 &&
          stats !== null &&
          stats.storage.threads === 0 &&
          !scopes.some((row) => sameScope(row, query.scope as SelectedScope)))),
  );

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
    recordReady = false;
    keyUnknown = false;
    reflections = [];
    reflectionsFailed = false;
    activeFactQuery = null;
    // The numbers on screen are the whole account's; this page shows its own, once they arrive.
    stats = null;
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
      } catch {
        if (token !== recordToken) return;
        factsState = { items: [], total: 0, loading: false, error: false, done: true };
        keyUnknown = true;
        recordReady = true;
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
    if (token === recordToken) recordReady = true;
  }

  function closeRecord(): void {
    recordToken += 1;
    selected = null;
    recordReady = false;
    keyUnknown = false;
    reflections = [];
    error = null;
    say(null);
    activeFactQuery = null;
    factsState = { items: [], total: null, loading: false, error: false, done: false };
    stats = null;
    statsFailed = false;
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

  // The refresh control in the header: the data on the current page is read again and swapped
  // in place. Nothing on screen is cleared first: no grey shapes, no lost scroll position.
  async function refreshAll(): Promise<void> {
    if (recordId === null) {
      await Promise.all([loadStats(null), refreshScopes(), loadKeyList(true)]);
    } else if (selected !== null && recordReady) {
      // An open fact is edited from its loaded row: leave the rows alone until it is closed.
      const facts = query.fact === null ? factsLoader.refresh(MAX_PAGE_SIZE) : null;
      await Promise.all([loadStats(), facts, loadReflections()]);
    }
  }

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
  // The add and edit dialogs, and the MCP guide, are part of the URL (?add=1, ?fact=<id>,
  // ?mcp=<tab>), so a refresh, back and a copied link bring the same dialog back. The edit
  // dialog needs the fact itself: it is read from the loaded rows, and more batches are
  // fetched (a few) when it is further down.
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

  let editingReflection = $state<Reflection | null>(null);
  let confirmingFactDelete = $state<Fact | null>(null);
  let confirmingReflectionDelete = $state<Reflection | null>(null);
  let deleting = $state(false);
  let deleteError = $state<string | null>(null);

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
    if (!query.add && query.fact === null && query.mcp === null) dialogPushed = false;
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
    deleteError = null;
    confirmingFactDelete = f;
  }

  async function confirmDeleteFact(): Promise<void> {
    const f = confirmingFactDelete;
    if (f === null || deleting) return;
    deleting = true;
    deleteError = null;
    try {
      await deleteFact(f.id);
      confirmingFactDelete = null;
      // Deleted from inside its edit dialog: that dialog has nothing left to edit.
      if (query.fact !== null) closeDialog({ fact: null });
      afterFactsChanged();
    } catch (e) {
      deleteError = errorText(e, $t('Failed to delete fact'));
    } finally {
      deleting = false;
    }
  }

  function askDeleteReflection(r: { id: string }): void {
    error = null;
    deleteError = null;
    confirmingReflectionDelete = reflections.find((item) => item.id === r.id) ?? null;
  }

  async function confirmDeleteReflection(): Promise<void> {
    const r = confirmingReflectionDelete;
    if (r === null || deleting) return;
    deleting = true;
    deleteError = null;
    try {
      await deleteReflection(r.id, r.status === 'archived');
      confirmingReflectionDelete = null;
      await Promise.all([loadReflections(), loadStats()]);
      void refreshScopes();
    } catch (e) {
      deleteError = errorText(e, $t('Failed to delete summary'));
    } finally {
      deleting = false;
    }
  }

  // First paint: the loader already seeded the spaces and the numbers; a record page loads
  // through the URL effect above. An old ?tab=key link scrolls to the keys.
  onMount(() => {
    if (initialStats === null && query.key === null && query.scope === null) void loadStats(null);
    void loadKeyList();
    if (query.tab === 'key' && query.key === null) {
      document.getElementById('memory-keys')?.scrollIntoView({ block: 'start' });
    }
  });

  // ── Tables ───────────────────────────────────────────────────────────────────
  const spaceColumns = $derived<DataColumn[]>([
    { id: 'name', header: $t('Name'), primary: true, width: '20rem' },
    { id: 'summary', header: $t('Summary'), wide: true },
    { id: 'facts', header: $t('Facts'), align: 'end', width: 'fit' },
    { id: 'learned', header: $t('Last learned'), width: 'fit' },
  ]);

  const keyColumns = $derived<DataColumn[]>([
    // The name column is as wide as the spaces table's, so the second column starts at the
    // same edge in both tables; the space takes the room left and the mode sits at the end.
    { id: 'key', header: $t('Name'), primary: true, width: '20rem' },
    { id: 'space', header: $t('Memory space') },
    { id: 'mode', header: $t('Memory mode'), width: 'fit' },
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

  // The facts heading counts only while the list is narrowed: unfiltered, the number is in the
  // numbers card above and would just be printed twice.
  const narrowed = $derived(query.search !== '' || query.status !== 'active');
  const factsMeta = $derived(
    narrowed && factsState.total !== null
      ? $t('Found {count}', { count: num(factsState.total) })
      : undefined,
  );

  function spaceName(row: MemoryScope): string {
    return row.projectId ?? $t('Whole account');
  }

  function spaceCaption(row: MemoryScope): string {
    return [
      row.resourceId !== null ? `${$t('Resource')} ${row.resourceId}` : null,
      row.threadId !== null ? `${$t('Thread')} ${row.threadId}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
  }

  // The card's title already says "memory spaces"; the count beside it is only the total.
  const spacesMeta = $derived($t('{count} in total', { count: num(scopesTotal) }));

  const emptyFactsTitle = $derived(
    query.search !== ''
      ? $t('No facts contain “{query}”', { query: query.search })
      : query.status === 'superseded'
        ? $t('No replaced facts')
        : query.status === 'archived'
          ? $t('No archived facts')
          : query.status === 'pruned'
            ? $t('No deleted facts')
            : $t('No facts remembered yet'),
  );
</script>

{#snippet mcpButton()}
  <button type="button" class="btn-secondary" onclick={() => openDialog({ mcp: 'chatgpt' })}
    >{$t('Connect via MCP')}</button
  >
{/snippet}

{#snippet headerActions()}
  <RefreshControl {...REFRESH_STORAGE} onRefresh={() => refreshAll()} />
  {#if recordId === null}
    {@render mcpButton()}
  {/if}
{/snippet}

{#snippet recordMeta()}
  <span data-testid="memory-record-meta" class="flex flex-wrap items-center gap-x-3 gap-y-1">
    {#each recordMetaParts as part (part.kind)}
      <span>{partLabel(part.kind)} <span class="text-ink-strong">{part.value}</span></span>
    {/each}
  </span>
{/snippet}

{#snippet spaceCell(row: MemoryScope, column: DataColumn)}
  {#if column.id === 'name'}
    <span class="flex min-w-0 flex-col">
      <span class="[overflow-wrap:anywhere]">{spaceName(row)}</span>
      {#if spaceCaption(row)}
        <span class="text-caption font-normal text-ink-muted [overflow-wrap:anywhere]"
          >{spaceCaption(row)}</span
        >
      {/if}
    </span>
  {:else if column.id === 'summary'}
    {#if row.reflectionCount === 0}
      <span class="text-ink-muted">{$t('No summary yet')}</span>
    {:else if previews[scopeRowKey(row)]}
      <span
        class="line-clamp-2 whitespace-normal font-normal text-ink-muted [overflow-wrap:anywhere]"
        data-testid="scope-preview">{previews[scopeRowKey(row)]}</span
      >
    {:else}
      <span
        class="block h-4 w-2/3 animate-pulse rounded bg-neutral-soft"
        aria-hidden="true"
        data-testid="scope-preview-pending"
      ></span>
    {/if}
  {:else if column.id === 'facts'}
    <span class="tabular-nums">
      <span class="hidden table-mode:inline">{num(row.factCount)}</span>
      <span class="table-mode:hidden">{$t('{count} facts', { count: num(row.factCount) })}</span>
    </span>
  {:else if row.lastUpdated}
    <span class="whitespace-nowrap text-ink-muted" title={whenFull(row.lastUpdated)}
      >{when(row.lastUpdated)}</span
    >
  {/if}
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
  <div data-testid="facts-empty">
    <EmptyState
      title={emptyFactsTitle}
      description={query.search === '' && (query.status === 'active' || query.status === 'all')
        ? $t(
            'Once a key has memory on, Helm notes facts from its conversations. You can also add one yourself.',
          )
        : undefined}
    >
      {#snippet action()}
        {#if query.search !== ''}
          <button type="button" class="btn-secondary" onclick={() => go({ search: '' }, true)}
            >{$t('Clear search')}</button
          >
        {:else if query.status !== 'active' && query.status !== 'all'}
          <button type="button" class="btn-secondary" onclick={() => go({ status: 'active' }, true)}
            >{$t('Show active facts')}</button
          >
        {:else}
          <button
            type="button"
            class="btn-secondary"
            onclick={() => {
              say(null);
              openDialog({ add: true, fact: null });
            }}>{$t('Add fact')}</button
          >
        {/if}
      {/snippet}
    </EmptyState>
  </div>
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
{/snippet}

{#snippet failure(testid: string, message: string, retry: () => void)}
  <div
    class="flex flex-wrap items-center gap-3 px-[var(--space-card)] py-4"
    role="alert"
    data-testid={testid}
  >
    <p class="text-body text-danger-fg">{message}</p>
    <button type="button" class="btn-secondary" onclick={retry}>{$t('Try again')}</button>
  </div>
{/snippet}

{#snippet keysSwitch()}
  {#if keysLoaded}
    <Segmented
      label={$t('Which keys to show')}
      value={query.keys}
      options={keysSwitchOptions}
      onchange={(value) => go({ keys: value }, true)}
    />
  {/if}
{/snippet}

{#snippet numbers(testid: string)}
  <Card padding="none" {testid}>
    {#if stats || !statsFailed}
      <!-- While the numbers load, the same strip is drawn as grey bars (stats = null): the
           card keeps its final height. -->
      <div
        class="p-[var(--space-card)]"
        role={stats ? undefined : 'status'}
        aria-label={stats ? undefined : $t('Loading…')}
      >
        <MemoryStats
          {stats}
          labels={memoryStatsLabels($t)}
          formatNumber={num}
          formatTime={when}
          testid="memory-stat-strip"
        />
      </div>
    {/if}
    {#if statsFailed}
      {@render failure(
        'stats-error',
        $t('The numbers could not be loaded.'),
        () => void loadStats(recordId === null ? null : selected),
      )}
    {/if}
  </Card>
{/snippet}

{#if recordId === null}
  <Page
    title={$t('Memory')}
    description={$t(
      'The facts Helm has noted from conversations, and a summary of each project. Keys with memory on use them in later requests.',
    )}
    secondary={headerActions}
    testid="memory-list"
    canvas
  >
    {@render notices()}
    <CardGrid testid="memory-grid">
      {@render numbers('memory-stats')}

      <Card title={$t('Memory spaces')} meta={spacesMeta} padding="none" testid="memory-spaces">
        {#if scopes.length === 0}
          <EmptyState
            testid="scope-empty"
            title={$t('No memory yet')}
            description={$t(
              'Turn memory on in a key’s settings, and Helm starts keeping what it learns from that key’s conversations here.',
            )}
          >
            {#snippet action()}
              <a class="btn-secondary" href="{base}/keys">{$t('Turn it on')}</a>
            {/snippet}
          </EmptyState>
        {:else}
          <DataTable
            columns={spaceColumns}
            rows={scopes}
            rowKey={scopeRowKey}
            rowHref={(row) =>
              recordHref({
                scope: {
                  accountId: row.accountId,
                  projectId: row.projectId,
                  resourceId: row.resourceId,
                  threadId: row.threadId,
                },
              })}
            cell={spaceCell}
            rowTestid={() => 'scope-row'}
            stackBelow="mid"
            phoneLines
            testid="scope-list"
          />
          {#if loadingScopes}
            <p
              class="px-[var(--space-card)] py-3 text-caption text-ink-muted"
              role="status"
              data-testid="scopes-more"
            >
              {$t('Loading more…')}
            </p>
          {/if}
        {/if}
      </Card>

      {#if scopes.length < scopesTotal}
        <InfiniteSentinel onvisible={() => void loadMoreScopes()} watch={scopes.length} />
      {/if}

      <Card
        id="memory-keys"
        title={$t('Which keys use memory')}
        actions={keysSwitch}
        padding="none"
        testid="memory-keys"
      >
        {#if keysFailed}
          {@render failure(
            'keys-error',
            $t('The keys could not be loaded.'),
            () => void loadKeyList(true),
          )}
        {:else if !keysLoaded}
          <SkeletonRows rows={3} lines={1} testid="keys-skeleton" />
        {:else if shownKeys.length === 0 && keys.length > 0}
          <EmptyState
            testid="keys-empty"
            title={$t('No key has memory turned on yet')}
            description={$t(
              'Helm only records conversations once you turn memory on in a key’s settings.',
            )}
          >
            {#snippet action()}
              <a class="btn-secondary" href="{base}/keys">{$t('Turn it on')}</a>
            {/snippet}
          </EmptyState>
        {:else}
          <DataTable
            columns={keyColumns}
            rows={shownKeys}
            rowKey={(row) => row.key_id}
            rowHref={(row) => recordHref({ tab: 'key', key: row.key_id })}
            cell={keyCell}
            rowTestid={() => 'key-row'}
            empty={noKeys}
            stackBelow="mid"
            phoneLines
            testid="key-list"
          />
        {/if}
      </Card>

      <Card padding="none" testid="memory-ops">
        <div
          class="px-[calc(var(--space-card)-0.25rem)] py-1 [&_[data-ui='disclosure']]:border-y-0"
        >
          <Disclosure
            kind="advanced"
            label={$t('Operating details (for troubleshooting)')}
            bind:open={statusOpen}
            testid="memory-status-details"
            triggerTestid="memory-status-toggle"
          >
            {#if opsGroups}
              <div class="grid gap-x-10 gap-y-6 py-2 @3xl:grid-cols-2 @7xl:grid-cols-4">
                {#each opsGroups as group (group.id)}
                  <div class="flex min-w-0 flex-col gap-2" data-testid="memory-ops-group">
                    <h3 class="text-label font-medium text-ink-strong">{group.title}</h3>
                    {#if group.rows.length > 0}
                      <FactGrid items={group.rows} layout="rows" />
                    {/if}
                    {#if group.note}
                      <p class="text-body text-ink-muted">{group.note}</p>
                    {/if}
                  </div>
                {/each}
              </div>
            {:else if statsFailed}
              <p class="px-1 py-2 text-body text-danger-fg">
                {$t('The numbers could not be loaded.')}
              </p>
            {:else}
              <p class="px-1 py-2 text-body text-ink-muted">{$t('Loading…')}</p>
            {/if}
          </Disclosure>
        </div>
      </Card>
    </CardGrid>
  </Page>
{:else}
  <Page
    title={recordTitle}
    meta={recordMetaParts.length > 0 ? recordMeta : undefined}
    secondary={headerActions}
    testid="memory-record"
    canvas
  >
    {@render notices()}
    {#if notFound}
      <Card padding="none" testid="memory-not-found-card">
        <EmptyState
          testid="memory-not-found"
          title={$t('This memory space was not found')}
          description={$t('It may have been removed, or the link is not right.')}
        >
          {#snippet action()}
            <a class="btn-secondary" href="{base}/memory">{$t('Back to memory')}</a>
          {/snippet}
        </EmptyState>
      </Card>
    {:else}
      <CardGrid testid="memory-record-grid">
        {@render numbers('memory-record-stats')}

        {#if reflectionsFailed}
          <Card title={memorySummaryLabels($t).title} padding="none" testid="memory-reflections">
            {@render failure(
              'reflections-error',
              $t('The summary could not be loaded.'),
              () => void loadReflections(),
            )}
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
            showPrevious={query.status === 'all'}
            loading={loadingReflections || !recordReady}
            testid="memory-reflections"
          />
        {/if}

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
            <div role="status" aria-label={$t('Loading…')}>
              <SkeletonRows rows={5} lines={2} testid="facts-skeleton" />
            </div>
          {:else if !(factsState.error && factsState.items.length === 0)}
            <MemoryFactsTable
              rows={factRows}
              statusFilter={query.status}
              labels={memoryFactsLabels($t)}
              formatTime={when}
              formatTimeFull={whenFull}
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
              <p
                class="px-[var(--space-card)] py-3 text-caption text-ink-muted"
                role="status"
                data-testid="facts-more"
              >
                {$t('Loading more…')}
              </p>
            {/if}
          {/if}
          {#if factsState.error}
            <div
              class="flex flex-wrap items-center gap-3 px-[var(--space-card)] py-4"
              data-testid="facts-error"
            >
              <p class="text-body text-danger-fg">{$t('The facts could not be loaded.')}</p>
              <button type="button" class="btn-secondary" onclick={() => void factsLoader.retry()}
                >{$t('Try again')}</button
              >
            </div>
          {/if}
        </Card>
      </CardGrid>
    {/if}
  </Page>
{/if}

{#if query.mcp}
  <ConnectMcpDialog
    tab={query.mcp}
    ontabchange={(tab) => go({ mcp: tab }, true)}
    onclose={() => closeDialog({ mcp: null })}
  />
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
    ondelete={() => askDeleteFact(editingFact)}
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
  <MemoryConfirmDelete
    title={$t('Delete this fact?')}
    quote={confirmingFactDelete.factText}
    body={$t(
      'Only this fact is removed. The conversation it came from stays, so Helm may learn it again.',
    )}
    labels={memoryDeleteLabels($t)}
    busy={deleting}
    error={deleteError}
    onconfirm={confirmDeleteFact}
    onclose={() => (confirmingFactDelete = null)}
  />
{/if}

{#if confirmingReflectionDelete}
  <MemoryConfirmDelete
    title={$t('Delete the summary of {name}?', { name: recordTitle })}
    body={confirmingReflectionDelete.status === 'active'
      ? $t('Helm stops using this summary. It is archived, not erased.')
      : $t(
          'Every earlier version of this summary is removed for good. The conversations and facts are not affected.',
        )}
    labels={memoryDeleteLabels($t)}
    busy={deleting}
    error={deleteError}
    onconfirm={confirmDeleteReflection}
    onclose={() => (confirmingReflectionDelete = null)}
  />
{/if}
