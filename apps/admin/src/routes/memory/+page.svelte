<script lang="ts">
  import { errorText } from '$lib/errors';
  import {
    Callout,
    Card,
    CardGrid,
    createPagedLoader,
    DataTable,
    type DataColumn,
    Disclosure,
    EmptyState,
    FactGrid,
    Page,
    type PagedState,
    Select,
    Tabs,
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
    type MemoryStats,
    type Reflection,
    resolveKey,
  } from '$lib/api/memory.js';
  import AddFactDialog from '$lib/components/AddFactDialog.svelte';
  import ConnectMcpDialog from '$lib/components/ConnectMcpDialog.svelte';
  import EditFactDialog from '$lib/components/EditFactDialog.svelte';
  import EditReflectionDialog from '$lib/components/EditReflectionDialog.svelte';
  import Modal from '$lib/components/Modal.svelte';
  import RefreshControl from '$lib/components/RefreshControl.svelte';
  import { formatNumber, formatTimestamp } from '$lib/format.js';
  import { enumLabel } from '$lib/format/enum-labels.js';
  import { locale, t } from '$lib/i18n';
  import {
    type MemoryQuery,
    type MemoryTab,
    memorySearch,
    memoryStatusSummary,
    parseMemoryQuery,
    sameScope,
    scopeId,
    scopeParts,
    scopePath,
    type SelectedScope,
  } from '$lib/memory-view.js';

  // Memory management (docs/13), as a drill-down with two levels, both in the URL:
  //   /memory                       the list: status line, Scope | Key tabs, one table
  //   /memory?scope=… (or ?key=…)   one record page: its summary, then its remembered facts
  // There are no list | detail panes: a row opens the record page, the breadcrumb comes back.
  // This is a MANAGEMENT surface — it can show superseded/archived/pruned rows (status
  // filter) and soft-deletes (facts → pruned, reflections → archived) so an operator can
  // curate what the gateway remembers. Pure consumer of /admin/api/memory/* (CLAUDE.md
  // Principle 1); the loader seeds one scope page, keys and facts load on demand.
  let {
    data,
  }: {
    data: {
      scopePage: { rows: MemoryScope[]; total: number };
      initialStats?: MemoryStats;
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
      ...next,
    });
    return `${base}/memory${search ? `?${search}` : ''}`;
  }

  // ── Scopes (level 1, Scope tab) ──────────────────────────────────────────────
  const SCOPE_PAGE_SIZE = 50;
  let scopes = $state<MemoryScope[]>(initialScopePage.rows);
  let scopesTotal = $state(initialScopePage.total);
  let loadingScopes = $state(false);

  async function loadMoreScopes(): Promise<void> {
    if (loadingScopes || scopes.length >= scopesTotal) return;
    loadingScopes = true;
    try {
      const next = await listScopes({ limit: SCOPE_PAGE_SIZE, offset: scopes.length });
      const seen = new Set(scopes.map(scopeRowKey));
      scopes = [...scopes, ...next.rows.filter((row) => !seen.has(scopeRowKey(row)))];
      scopesTotal = next.total;
    } catch (e) {
      error = errorText(e, $t('Failed to load memory scopes'));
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
      error = errorText(e, $t('Failed to load memory scopes'));
    }
  }

  function scopeRowKey(s: MemoryScope): string {
    return scopeId(s);
  }

  // ── Keys (level 1, Key tab; also the name of a key's page) ───────────────────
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

  $effect(() => {
    if (query.tab === 'key' || query.key !== null) untrack(() => void loadKeyList());
  });

  // ── Status line ──────────────────────────────────────────────────────────────
  let error = $state<string | null>(null);
  let statsError = $state<string | null>(null);
  // Neutral (non-error) feedback — e.g. "fact added" / "already existed". Cleared when a
  // new record opens.
  let notice = $state<string | null>(null);
  let stats = $state<MemoryStats | null>(initialStats);

  function compactNumber(value: number): string {
    return formatNumber(value, $locale);
  }

  function ageFromNow(
    iso: string | null,
    baseIso: string | null = stats?.generatedAt ?? null,
  ): string | null {
    if (iso === null || baseIso === null) return null;
    return lagLabel(Math.max(0, new Date(baseIso).getTime() - new Date(iso).getTime()));
  }

  // A wait as "5m" / "2h" / "3d".
  function lagLabel(ms: number | null): string {
    if (ms === null) return '—';
    const minutes = Math.floor(ms / 60_000);
    if (minutes < 1) return $t('<1m');
    if (minutes < 60) return $t('{count}m', { count: minutes });
    const hours = Math.floor(minutes / 60);
    if (hours < 48) return $t('{count}h', { count: hours });
    return $t('{count}d', { count: Math.floor(hours / 24) });
  }

  function statsBadge(s: MemoryStats | null): string {
    if (s === null) return $t('Unknown');
    if (s.queue.staleRunning > 0) return $t('Stale jobs');
    if (s.queue.running > 0) return $t('Running');
    if (s.queue.pending > 0) return $t('Queued');
    return $t('Idle');
  }

  const summary = $derived(memoryStatusSummary(stats));

  // The job and storage detail is for when something looks wrong; browsing is the main job,
  // so it starts folded. The choice is remembered on this browser.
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

  const queueFacts = $derived.by(() => {
    if (stats === null) return [];
    const q = stats.queue;
    const coverage = stats.coverage;
    const sample = stats.sample;
    const s = stats.storage;
    const a = stats.activity;
    const at = (iso: string | null): string | null => (iso ? formatTimestamp(iso, $locale) : null);
    return [
      ...(coverage
        ? [
            {
              label: $t('Source recorded / missing'),
              value: coverage.withSource + ' / ' + coverage.withoutSource,
            },
            {
              label: $t('Awaiting review / disabled'),
              value: coverage.pending + ' / ' + coverage.disabled,
            },
          ]
        : []),
      ...(sample
        ? [
            {
              label: $t('Last {n} requests · eligible / injected', { n: sample.requests }),
              value: sample.opportunities + ' / ' + sample.hydrated,
            },
            {
              label: $t('Input queued / stored / failures'),
              value: [sample.queued, sample.stored, sample.failed].join(' / '),
            },
            { label: $t('Requests with memory · known total cost (USD)'), value: sample.hydratedRequestUsd?.toFixed(6) ?? '—' },
            { label: $t('Extra input tokens'), value: compactNumber(sample.tokens) },
            {
              label: $t('Why memory was skipped'),
              value:
                Object.entries(sample.reasons)
                  .map(([k, n]) => k + ' × ' + n)
                  .join(' · ') || '—',
            },
          ]
        : stats.sampleUnavailable
          ? [{ label: $t('Recent requests'), value: $t('Unavailable') }]
          : []),

      {
        label: $t('Queue'),
        value: [
          $t('{count} pending', { count: compactNumber(q.pending) }),
          $t('{count} running', { count: compactNumber(q.running) }),
          $t('{count} stale', { count: compactNumber(q.staleRunning) }),
        ].join(' · '),
      },
      {
        label: $t('Lag'),
        value:
          q.oldestPendingAt === null && q.oldestRunningAt === null
            ? null
            : [
                ageFromNow(q.oldestPendingAt) ?? '—',
                $t('Oldest running: {age}', { age: ageFromNow(q.oldestRunningAt) ?? '—' }),
              ].join(' · '),
      },
      {
        label: $t('Raw input'),
        value: [
          compactNumber(s.messages),
          $t('{count} threads', { count: compactNumber(s.threads) }),
          $t('{count} observations', { count: compactNumber(s.observations) }),
        ].join(' · '),
      },
      {
        label: $t('Learned'),
        value: [
          $t('{count} active facts', { count: compactNumber(s.activeFacts) }),
          $t('{count} active reflections', { count: compactNumber(s.activeReflections) }),
        ].join(' · '),
      },
      { label: $t('Last raw message'), value: at(a.lastMessageAt) },
      { label: $t('Last observation'), value: at(a.lastObservationAt) },
      { label: $t('Last completed job'), value: at(q.newestDoneAt) },
      { label: $t('Last refreshed'), value: at(stats.generatedAt) },
    ];
  });

  const jobFacts = $derived(
    (stats?.queue.byType ?? []).map((row) => ({
      label: `${$t(enumLabel('memoryJobType', row.type))} · ${$t(enumLabel('memoryJobStatus', row.status))}`,
      value: compactNumber(row.count),
      testid: 'memory-job-row',
    })),
  );

  async function loadStats(scope: SelectedScope | null = selected): Promise<void> {
    statsError = null;
    try {
      stats = await getMemoryStats(scope === null ? {} : scopeQuery(scope));
    } catch (e) {
      statsError = errorText(e, $t('Failed to load memory status'));
    }
  }

  // ── The open record (level 2) ────────────────────────────────────────────────
  // accountId + project/resource/thread together address one memory scope.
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

  // The scope the page is about before (or without) a resolve: the URL's own scope, or the
  // key's resolved one.
  const recordScope = $derived(query.scope ?? selected);

  const recordTitle = $derived.by(() => {
    if (query.key !== null) {
      const k = keys.find((item) => item.key_id === query.key);
      return k ? keyName(k) : query.key;
    }
    if (query.scope !== null) return scopePath(query.scope) || $t('Whole account');
    return '';
  });

  // Counts for the heading line: the scope's row when the list has it, otherwise what the
  // scope's own status says.
  const recordCounts = $derived.by(() => {
    if (selected === null) return null;
    const row = scopes.find((item) => sameScope(item, selected as SelectedScope));
    if (row) return { facts: row.factCount, reflections: row.reflectionCount };
    if (stats === null) return null;
    return { facts: stats.storage.activeFacts, reflections: stats.storage.activeReflections };
  });

  function partLabel(kind: 'project' | 'resource' | 'thread'): string {
    return kind === 'project' ? $t('Project') : kind === 'resource' ? $t('Resource') : $t('Thread');
  }

  let reflections = $state<Reflection[]>([]);
  let reflectionsTotal = $state<number>(0);
  let loadingReflections = $state<boolean>(false);

  async function loadReflections(scope: SelectedScope | null = selected): Promise<void> {
    if (scope === null) return;
    loadingReflections = true;
    try {
      const result = await listReflections({ ...scopeQuery(scope), status: 'all' });
      if (selected !== null && !sameScope(selected, scope)) return;
      reflections = result.rows;
      reflectionsTotal = result.total;
    } catch (e) {
      error = errorText(e, $t('Failed to load reflections'));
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
    notice = null;
    selected = null;
    reflections = [];
    reflectionsTotal = 0;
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
    reflectionsTotal = 0;
    error = null;
    notice = null;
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

  const statusOptions = $derived([
    { value: 'active', label: $t('Active') },
    { value: 'superseded', label: $t('Superseded') },
    { value: 'archived', label: $t('Archived') },
    { value: 'pruned', label: $t('Pruned') },
    { value: 'all', label: $t('All') },
  ]);

  // ── Dialogs and row actions ──────────────────────────────────────────────────
  let showAddFact = $state<boolean>(false);
  let editingFact = $state<Fact | null>(null);
  let editingReflection = $state<Reflection | null>(null);
  // "Connect via MCP" guide — opened from the header, no minted key (the snippets carry a
  // copy-and-replace placeholder). Mirrors the API Keys "Connect a client".
  let showMcp = $state<boolean>(false);
  let confirmingFactDelete = $state<Fact | null>(null);
  let confirmingReflectionDelete = $state<Reflection | null>(null);

  // A status for a fact: a live fact is the normal case (a dot); superseded / archived /
  // pruned are the exceptions and get a neutral pill.
  function factStatus(f: Fact): { live: boolean; text: string } {
    if (f.status === 'active') {
      if (f.expiredAt !== null)
        return { live: false, text: $t(enumLabel('memoryFactStatus', 'superseded')) };
      return { live: true, text: $t(enumLabel('memoryFactStatus', 'active')) };
    }
    return { live: false, text: $t(enumLabel('memoryFactStatus', f.status)) };
  }

  function startEditFact(f: Fact): void {
    error = null;
    editingFact = f;
  }

  // Counts shown on the list and the record page changed; the facts reload from the top.
  function afterFactsChanged(): void {
    void reloadFacts();
    void loadStats();
    void refreshScopes();
  }

  function onFactSaved(): void {
    editingFact = null;
    // The status filter may now exclude the edited row — reload to reflect it.
    afterFactsChanged();
  }

  // After adding a fact: close, jump to the live (Active) view so the new row is visible,
  // and surface what reconciliation did — a re-added identical fact is a no-op (deduped),
  // and a same-subject add replaces the older one (superseded).
  function onFactCreated(result: FactCreateResult): void {
    showAddFact = false;
    error = null;
    notice = result.deduped
      ? $t('That fact already exists — no duplicate was created.')
      : result.superseded.length > 0
        ? $t('Fact added — it replaced an older fact on the same subject.')
        : $t('Fact added.');
    if (query.status !== 'active' || query.search !== '') {
      // The URL change reloads the list through the filters effect.
      go({ status: 'active', search: '' }, true);
      void loadStats();
      void refreshScopes();
    } else {
      afterFactsChanged();
    }
  }

  function startEditReflection(r: Reflection): void {
    error = null;
    editingReflection = r;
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

  function askDeleteReflection(r: Reflection): void {
    error = null;
    confirmingReflectionDelete = r;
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
      error = errorText(e, $t('Failed to delete reflection'));
    }
  }

  // First paint: the loader already seeded the list and the status; a record page loads
  // through the URL effect above.
  onMount(() => {
    if (initialStats === null) void loadStats(null);
  });

  // ── Tables ───────────────────────────────────────────────────────────────────
  const scopeColumns = $derived<DataColumn[]>([
    { id: 'scope', header: $t('Scope'), primary: true },
    { id: 'factCount', header: $t('Facts'), align: 'end', width: 'fit' },
    { id: 'reflectionCount', header: $t('Reflections'), align: 'end', width: 'fit' },
    { id: 'lastUpdated', header: $t('Last updated'), width: 'fit' },
    { id: 'open', header: '', width: 'fit', align: 'end', hideBelow: '40rem' },
  ]);

  const keyColumns = $derived<DataColumn[]>([
    { id: 'key', header: $t('Key'), primary: true },
    { id: 'project', header: $t('Project'), hideBelow: '40rem' },
    { id: 'state', header: $t('Status'), width: 'fit', hideBelow: '40rem' },
    { id: 'open', header: '', width: 'fit', align: 'end', hideBelow: '40rem' },
  ]);

  const factColumns = $derived<DataColumn[]>([
    { id: 'subject', header: $t('Subject'), primary: true, width: '12rem' },
    { id: 'text', header: $t('Content') },
    { id: 'importance', header: $t('Importance'), align: 'end', width: 'fit' },
    { id: 'status', header: $t('Status'), width: 'fit' },
    { id: 'updated', header: $t('Updated'), width: 'fit' },
  ]);

  const tabItems = $derived([
    { id: 'scope', label: $t('Scope') },
    { id: 'key', label: $t('Key') },
  ]);
</script>

{#snippet reflectionMeta(reflection: Reflection)}
  <span class="inline-flex flex-wrap items-center gap-x-2 text-caption text-ink-muted">
    {#if reflection.status === 'active'}
      <span class="status-dot status-dot-success"
        >{$t(enumLabel('memoryFactStatus', 'active'))}</span
      >
    {:else}
      <span class="badge-neutral">{$t(enumLabel('memoryFactStatus', reflection.status))}</span>
    {/if}
    <span>{$t('Version')} {reflection.version}</span>
    <span aria-hidden="true">·</span>
    <span>{formatTimestamp(reflection.updatedAt, $locale)}</span>
  </span>
{/snippet}

{#snippet reflectionActions(reflection: Reflection)}
  <button type="button" class="btn-quiet" onclick={() => startEditReflection(reflection)}
    >{$t('Edit')}</button
  >
  <button type="button" class="btn-quiet-danger" onclick={() => askDeleteReflection(reflection)}
    >{$t('Delete')}</button
  >
{/snippet}

{#snippet reflectionHeader()}
  {#if reflections.length === 1}
    {@const only = reflections[0] as Reflection}
    {@render reflectionMeta(only)}
    {@render reflectionActions(only)}
  {/if}
{/snippet}

{#snippet factsCount()}
  {#if factsState.total !== null}
    <span class="text-body tabular-nums text-ink-muted" data-testid="section-count"
      >{formatNumber(factsState.total, $locale)}</span
    >
  {/if}
{/snippet}

{#snippet recordMeta()}
  <span data-testid="memory-record-meta" class="flex flex-wrap items-center gap-x-3 gap-y-1">
    {#if recordCounts}
      <span class="tabular-nums"
        >{$t('{count} facts', { count: compactNumber(recordCounts.facts) })} · {$t(
          '{count} reflections',
          { count: compactNumber(recordCounts.reflections) },
        )}</span
      >
    {/if}
    {#if recordScope}
      {#each scopeParts(recordScope) as part (part.kind)}
        <span>{partLabel(part.kind)} <span class="text-ink-strong">{part.value}</span></span>
      {/each}
    {/if}
  </span>
{/snippet}

{#snippet mcpButton()}
  <button type="button" class="btn-primary" onclick={() => (showMcp = true)}
    >{$t('Connect via MCP')}</button
  >
{/snippet}

{#snippet refreshButton()}
  <RefreshControl onRefresh={() => loadStats()} />
{/snippet}

{#snippet scopeCell(row: MemoryScope, column: DataColumn)}
  {#if column.id === 'scope'}
    <span class="block max-w-[40rem] truncate">{scopePath(row) || $t('Whole account')}</span>
  {:else if column.id === 'factCount'}
    <span class="tabular-nums">{compactNumber(row.factCount)}</span>
  {:else if column.id === 'reflectionCount'}
    <span class="tabular-nums">{compactNumber(row.reflectionCount)}</span>
  {:else if column.id === 'lastUpdated'}
    <span class="text-ink-muted"
      >{row.lastUpdated ? formatTimestamp(row.lastUpdated, $locale) : ''}</span
    >
  {:else}
    <span class="text-ink-faint" aria-hidden="true">›</span>
  {/if}
{/snippet}

{#snippet keyCell(row: ApiKeyView, column: DataColumn)}
  {#if column.id === 'key'}
    <span class="flex min-w-0 flex-col">
      <span class="truncate">{keyName(row)}</span>
      {#if row.name && row.name.length > 0}
        <span class="truncate font-mono text-caption font-normal text-ink-muted">{row.prefix}</span>
      {/if}
    </span>
  {:else if column.id === 'project'}
    <span class="text-ink-muted">{row.memory_project_id ?? $t('Private to this key')}</span>
  {:else if column.id === 'state'}
    {#if row.disabled}<span class="badge-neutral">{$t('Disabled')}</span>{/if}
  {:else}
    <span class="text-ink-faint" aria-hidden="true">›</span>
  {/if}
{/snippet}

{#snippet factCell(row: Fact, column: DataColumn)}
  {#if column.id === 'subject'}
    <span class="block max-w-[12rem] truncate font-mono text-body font-medium text-ink"
      >{row.subjectKey}</span
    >
  {:else if column.id === 'text'}
    <span class="line-clamp-2 min-w-[14rem] whitespace-normal break-words text-ink-body"
      >{row.factText}</span
    >
  {:else if column.id === 'importance'}
    <span class="tabular-nums text-ink-muted">{row.importance.toFixed(2)}</span>
  {:else if column.id === 'status'}
    {@const status = factStatus(row)}
    {#if status.live}
      <span class="status-dot status-dot-success">{status.text}</span>
    {:else}
      <span class="badge-neutral">{status.text}</span>
    {/if}
  {:else}
    <span class="text-ink-muted">{formatTimestamp(row.updatedAt, $locale)}</span>
  {/if}
{/snippet}

{#snippet factMenu(row: Fact)}
  <button type="button" class="menu-item" onclick={() => startEditFact(row)}>{$t('Edit')}</button>
  <div role="separator" class="my-1 border-t border-border-hair"></div>
  <button type="button" class="menu-item-danger" onclick={() => askDeleteFact(row)}
    >{$t('Delete')}</button
  >
{/snippet}

{#snippet noScopes()}
  <EmptyState
    title={$t('No memory yet. The gateway forms facts and reflections as it serves traffic.')}
  />
{/snippet}

{#snippet noKeys()}
  <EmptyState title={$t('No keys yet.')} />
{/snippet}

{#snippet noFacts()}
  <EmptyState title={$t('No facts for this scope and filter.')} />
{/snippet}

{#snippet notices()}
  {#if error}
    <Callout tone="danger">{error}</Callout>
  {/if}
  {#if notice}
    <Callout tone="success">{notice}</Callout>
  {/if}
{/snippet}

{#if recordId === null}
  <Page
    title={$t('Memory')}
    description={$t(
      'What the gateway has learned: the facts it remembers and a summary of each scope.',
    )}
    primary={mcpButton}
    testid="memory-list"
    canvas
  >
    <!-- Canvas + two cards, one column: the gateway's memory status (one line, the job detail
         folded under it), then the scopes or keys to open. -->
    {@render notices()}
    <CardGrid testid="memory-grid">
      <Card title={$t('Status')} actions={refreshButton} testid="memory-stats">
        <!-- ONE muted line (state · queue · wait · last activity). The job and storage detail
             sits in a Disclosure under it; the choice is remembered. -->
        <div class="flex flex-col gap-3">
          <div
            data-testid="memory-status-summary"
            class="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-1 text-body text-ink-muted"
          >
            <span
              class="status-dot"
              class:status-dot-success={summary.health === 'ok'}
              class:status-dot-warning={summary.health === 'warn'}
              data-health={summary.health}>{statsBadge(stats)}</span
            >
            <span
              >{$t('Queue')}
              <span class="tabular-nums text-ink-strong"
                >{summary.queueOpen === null ? '—' : compactNumber(summary.queueOpen)}</span
              ></span
            >
            <span
              >{$t('Lag')}
              <span class="tabular-nums text-ink-strong">{lagLabel(summary.lagMs)}</span></span
            >
            <span
              >{$t('Last activity')}
              <span class="text-ink-strong"
                >{summary.lastActivityAt
                  ? formatTimestamp(summary.lastActivityAt, $locale)
                  : '—'}</span
              ></span
            >
          </div>
          {#if statsError}
            <Callout tone="danger">{statsError}</Callout>
          {/if}
          <Disclosure
            kind="advanced"
            label={$t('Job details')}
            bind:open={statusOpen}
            testid="memory-status-details"
            triggerTestid="memory-status-toggle"
          >
            <div class="flex flex-col gap-4">
              <FactGrid items={queueFacts} min="22rem" />
              <div class="flex flex-col gap-1">
                <p class="text-label text-ink-muted">{$t('Jobs by type')}</p>
                {#if jobFacts.length === 0}
                  <p class="text-body text-ink-muted">—</p>
                {:else}
                  <FactGrid items={jobFacts} layout="rows" />
                {/if}
              </div>
            </div>
          </Disclosure>
        </div>
      </Card>

      <Card padding="none" testid="memory-browse">
        <div class="px-[var(--space-card)] pt-3">
          <Tabs
            items={tabItems}
            active={query.tab}
            label={$t('Memory')}
            onselect={(id) => go({ tab: id as MemoryTab, scope: null, key: null })}
          />
        </div>

        {#if query.tab === 'scope'}
          <DataTable
            columns={scopeColumns}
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
            cell={scopeCell}
            rowTestid={() => 'scope-row'}
            onMore={scopes.length < scopesTotal ? () => void loadMoreScopes() : undefined}
            empty={noScopes}
            stackBelow="compact"
            testid="scope-list"
          />
        {:else}
          <div class="flex flex-col" data-testid="key-list">
            <p class="px-[var(--space-card)] py-3 text-caption text-ink-muted">
              {$t(
                "Showing memory for this key's account + default project (memory is shared across keys on the same account/project).",
              )}
            </p>
            {#if loadingKeys && keys.length === 0}
              <p class="px-[var(--space-card)] pb-4 text-body text-ink-muted">{$t('Loading…')}</p>
            {:else}
              <DataTable
                columns={keyColumns}
                rows={keys}
                rowKey={(row) => row.key_id}
                rowHref={(row) => recordHref({ tab: 'key', key: row.key_id })}
                cell={keyCell}
                rowTestid={() => 'key-row'}
                empty={noKeys}
                stackBelow="compact"
              />
            {/if}
          </div>
        {/if}
      </Card>
    </CardGrid>
  </Page>
{:else}
  <Page
    title={recordTitle}
    back={{
      href: recordHref(query.key !== null ? { tab: 'key' } : {}),
      label: $t('Memory'),
    }}
    meta={recordMeta}
    testid="memory-record"
    canvas
  >
    {@render notices()}
    {#if statsError}
      <Callout tone="danger">{statsError}</Callout>
    {/if}
    <CardGrid testid="memory-record-grid">
      <!-- The summary (the merged, slow-changing overview) comes FIRST, as prose in a reading
           measure. One summary: its meta and actions sit on the card header row. -->
      <Card title={$t('Reflections')} actions={reflectionHeader} testid="memory-reflections">
        {#if loadingReflections && reflections.length === 0}
          <p class="text-body text-ink-muted">{$t('Loading…')}</p>
        {:else if reflections.length === 0}
          <EmptyState title={$t('No reflections for this scope.')} />
        {:else}
          <div class="flex flex-col">
            {#each reflections as reflection (reflection.id)}
              <div
                data-testid="reflection-row"
                class="flex flex-col gap-2 border-t border-border-hair py-4 first:border-t-0 first:pt-0"
              >
                {#if reflections.length > 1}
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    {@render reflectionMeta(reflection)}
                    <div class="flex items-center gap-1">
                      {@render reflectionActions(reflection)}
                    </div>
                  </div>
                {/if}
                <p
                  class="max-w-[46rem] whitespace-pre-wrap break-words text-body leading-6 text-ink-body"
                >
                  {reflection.reflectionText}
                </p>
              </div>
            {/each}
          </div>
          {#if reflectionsTotal > reflections.length}
            <p class="text-caption text-ink-muted">
              {$t('Showing {count} of {total} reflections.', {
                count: reflections.length,
                total: reflectionsTotal,
              })}
            </p>
          {/if}
        {/if}
      </Card>

      <!-- The facts (the atomic detail): ONE toolbar row, then a table that loads as you scroll. -->
      <Card title={$t('Facts')} actions={factsCount} padding="none" testid="memory-facts">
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
                  placeholder={$t('Search fact text…')}
                  bind:value={searchText}
                  oninput={scheduleSearch}
                />
              </form>
              <label class="flex items-center gap-2 text-body">
                <span class="text-label text-ink-muted">{$t('Status')}</span>
                <Select
                  class="w-40"
                  aria-label={$t('Fact status filter')}
                  value={query.status}
                  options={statusOptions}
                  onchange={(value) => go({ status: value as FactStatusFilter }, true)}
                />
              </label>
            {/snippet}
            {#snippet end()}
              <button
                type="button"
                data-testid="add-fact"
                class="btn-primary-sm"
                onclick={() => {
                  notice = null;
                  showAddFact = true;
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
          <DataTable
            columns={factColumns}
            rows={factsState.items}
            rowKey={(row) => row.id}
            cell={factCell}
            onRowClick={startEditFact}
            rowMenu={factMenu}
            rowMenuLabel={$t('More actions')}
            rowMenuTestid={() => 'fact-menu'}
            rowTestid={() => 'fact-row'}
            onMore={factsState.done || factsState.error
              ? undefined
              : () => void factsLoader.loadMore()}
            loading={factsState.loading}
            empty={noFacts}
            stackBelow="mid"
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

{#if showAddFact && selected !== null}
  <AddFactDialog scope={selected} onsaved={onFactCreated} onclose={() => (showAddFact = false)} />
{/if}

{#if editingFact}
  <EditFactDialog fact={editingFact} onsaved={onFactSaved} onclose={() => (editingFact = null)} />
{/if}

{#if editingReflection}
  <EditReflectionDialog
    reflection={editingReflection}
    onsaved={onReflectionSaved}
    onclose={() => (editingReflection = null)}
  />
{/if}

{#if confirmingFactDelete}
  <Modal label={$t('Confirm delete')} onclose={() => (confirmingFactDelete = null)}>
    <h2 class="section-header">{$t('Delete fact')}</h2>
    <p class="mt-2 text-body text-amber-800">
      {$t(
        'Remove only this fact? The source remains and Helm may learn it again. Disable the topic to prevent this.',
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
  <Modal label={$t('Confirm delete')} onclose={() => (confirmingReflectionDelete = null)}>
    <h2 class="section-header">{$t('Delete reflection')}</h2>
    <p class="mt-2 text-body text-amber-800">
      {#if confirmingReflectionDelete.status === 'active'}
        {$t(
          'Remove this reflection? It is soft-deleted (archived) — the gateway stops injecting it.',
        )}
      {:else}
        {$t(
          'Permanently remove every archived summary in this scope? Original messages, derived facts and backups are unaffected.',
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
