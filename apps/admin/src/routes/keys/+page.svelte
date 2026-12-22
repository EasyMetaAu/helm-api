<script lang="ts">
  import {
    Card,
    CardGrid,
    type DataColumn,
    DataTable,
    EmptyState,
    Page,
    Segmented,
    Select,
    Toolbar,
  } from '@helm/ui';
  import { onDestroy, untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import { base } from '$app/paths';
  import { page } from '$app/stores';
  import type { ApiKeyView, KeyUsage } from '$lib/api/keys.js';
  import ConnectClientDialog from '$lib/components/ConnectClientDialog.svelte';
  import CreateKeyDialog from '$lib/components/CreateKeyDialog.svelte';
  import KeyActionsMenuItems from '$lib/components/KeyActionsMenuItems.svelte';
  import KeyDialogs from '$lib/components/KeyDialogs.svelte';
  import KeyStatus from '$lib/components/KeyStatus.svelte';
  import KeyTags from '$lib/components/KeyTags.svelte';
  import { formatCount, formatTokens, formatUsd } from '$lib/format.js';
  import { enumLabel } from '$lib/format/enum-labels.js';
  import { keyActionsFor } from '$lib/key-actions.js';
  import { hasRestrictions } from '$lib/key-caps.js';
  import {
    DEFAULT_KEY_LIST,
    filterAndSortKeys,
    type KeySort,
    type KeyStatusFilter,
    keyListStateToSearch,
    parseKeyListState,
  } from '$lib/key-list.js';
  import { t } from '$lib/i18n';
  import { tooltip } from '$lib/tooltip';

  // API key management view. HARD security line (CLAUDE.md Principle 7 / docs/06): the
  // list shows ONLY the display prefix + sha256-backed reference — never plaintext.
  // Plaintext appears only in the transient reveal / share / rotate dialogs (KeyDialogs),
  // then is wiped. This view is a pure consumer of /admin/api/* — it owns no auth logic
  // and persists no credentials.
  //
  // A row opens the key's own page; its "⋯" menu holds every management action. Search,
  // status and sort run in the browser over the loaded list and live in the URL.
  let { data }: { data: { keys: ApiKeyView[]; lanes: string[]; usage: KeyUsage[] } } = $props();

  let keys = $state<ApiKeyView[]>(untrack(() => data.keys));
  const lanes = untrack(() => data.lanes);

  // Today's per-key usage, keyed by key_id. A key absent from the map saw no traffic
  // today → the cell renders "—". Display-only (refreshed on the next load).
  const usageById = $derived(new Map(data.usage.map((u) => [u.key_id, u])));

  const detailHref = (keyId: string): string => `${base}/keys/${encodeURIComponent(keyId)}`;

  let showCreate = $state<boolean>(false);
  // The "Connect a client" guide, opened from the header or a row menu with no minted key
  // (so it shows a <your-helm-key> placeholder). The post-creation flow opens its own
  // instance pre-filled with the fresh plaintext (see CreateKeyDialog).
  // `?connect=1` (the Overview checklist's last step) opens it on arrival.
  let showConnect = $state<boolean>(untrack(() => $page.url.searchParams.get('connect') === '1'));
  let dialogs = $state<KeyDialogs>();

  // ── Search / status / sort (URL is the source of truth) ───────────────────────────
  const initial = untrack(() => parseKeyListState($page.url.searchParams));
  let q = $state(initial.q);
  let sort = $state<KeySort>(initial.sort);
  let status = $state<KeyStatusFilter>(initial.status);

  // The query string this page last wrote (or loaded with). A URL that already matches it is
  // our own write coming back — adopting it could drop characters typed meanwhile.
  let written = keyListStateToSearch(initial);

  // Back / forward / a pasted link: take the URL's state back in.
  $effect(() => {
    const next = parseKeyListState($page.url.searchParams);
    const search = keyListStateToSearch(next);
    if (search === written) return;
    written = search;
    q = next.q;
    sort = next.sort;
    status = next.status;
  });

  function syncUrl(): void {
    const search = keyListStateToSearch({ q, sort, status });
    written = search;
    void goto(search ? `?${search}` : '?', { replaceState: true, keepFocus: true, noScroll: true });
  }
  let typing: ReturnType<typeof setTimeout> | undefined;
  function onSearchInput(): void {
    clearTimeout(typing);
    typing = setTimeout(syncUrl, 250);
  }
  onDestroy(() => clearTimeout(typing));
  function clearFilters(): void {
    q = DEFAULT_KEY_LIST.q;
    sort = DEFAULT_KEY_LIST.sort;
    status = DEFAULT_KEY_LIST.status;
    syncUrl();
  }

  const visible = $derived(filterAndSortKeys(keys, usageById, { q, sort, status }));
  const filtered = $derived(q.trim() !== '' || status !== 'all');
  const activeFilterCount = $derived(
    (q.trim() !== '' ? 1 : 0) +
      (status !== 'all' ? 1 : 0) +
      (sort !== DEFAULT_KEY_LIST.sort ? 1 : 0),
  );
  // The restrictions column exists only while some listed key is restricted.
  const showRestrictions = $derived(visible.some(hasRestrictions));

  const SORT_LABELS: Record<KeySort, string> = {
    oldest: 'Oldest first',
    newest: 'Newest first',
    requests: 'Most requests today',
    cost: 'Highest cost today',
    errors: 'Most errors today',
    name: 'Name A–Z',
  };
  const STATUS_LABELS: Record<KeyStatusFilter, string> = {
    all: 'All',
    active: 'active',
    disabled: 'disabled',
    revoked: 'revoked',
  };
  const sortOptions = $derived(
    (Object.keys(SORT_LABELS) as KeySort[]).map((value) => ({
      value,
      label: $t(SORT_LABELS[value]),
    })),
  );
  const statusOptions = $derived(
    (Object.keys(STATUS_LABELS) as KeyStatusFilter[]).map((value) => ({
      value,
      label: $t(STATUS_LABELS[value]),
      testid: `keys-status-${value}`,
    })),
  );

  // ── The table ─────────────────────────────────────────────────────────────────────
  // Name · permissions and limits (only while a listed key is restricted) · today's usage ·
  // status · ⋯. The whole row opens the key's page (DataTable's row link).
  const columns = $derived<DataColumn[]>([
    { id: 'name', header: $t('Name'), primary: true },
    ...(showRestrictions
      ? [{ id: 'tags', header: $t('Permissions and limits') } satisfies DataColumn]
      : []),
    { id: 'usage', header: $t('Usage (today)'), width: 'fit' },
    { id: 'status', header: $t('Status'), width: 'fit' },
  ]);

  function onChange(keyId: string, patch: Partial<ApiKeyView>): void {
    keys = keys.map((k) => (k.key_id === keyId ? { ...k, ...patch } : k));
  }
  function onRemove(keyId: string): void {
    keys = keys.filter((k) => k.key_id !== keyId);
  }
  function onCreated(view: ApiKeyView): void {
    // Append the new key by its redacted view (prefix only). It is also re-fetched on
    // next load; here we just reflect it immediately. NEVER any plaintext.
    keys = [...keys, view];
  }
</script>

{#snippet nameCell(key: ApiKeyView)}
  <span class="inline-block max-w-full min-w-0 align-top">
    <span class="flex min-w-0 items-center gap-2">
      {#if key.name}
        <span class="truncate font-medium text-ink-strong" data-testid="key-name">{key.name}</span>
      {:else}
        <span class="truncate text-ink-muted" data-testid="key-name">{$t('Unnamed')}</span>
      {/if}
      {#if key.role === 'root'}
        <!-- The one-sentence warning rides on the badge, so the first row is as tall as the rest. -->
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <span
          class="badge-warning shrink-0"
          data-testid="root-warning"
          tabindex="0"
          use:tooltip={$t('Management plane only — do not feed production traffic.')}
          >{$t(enumLabel('role', key.role))}</span
        >
      {/if}
    </span>
    <span class="flex min-w-0 items-center gap-1.5 text-caption font-normal text-ink-muted">
      <code class="font-mono">{key.prefix}</code>
      {#if key.role !== 'root'}
        <span aria-hidden="true">·</span>
        <span data-testid="key-role">{$t(enumLabel('role', key.role))}</span>
      {/if}
    </span>
  </span>
{/snippet}

{#snippet usageCell(key: ApiKeyView)}
  {@const u = usageById.get(key.key_id)}
  {#if u}
    <div class="tabular-nums">
      <div class="text-ink-body">
        {formatCount(u.requests)}
        {$t('req')}{#if u.error_count > 0}
          · <span class="text-danger-fg">{formatCount(u.error_count)} {$t('err')}</span>{/if}
      </div>
      <div class="text-caption text-ink-muted">
        {formatUsd(u.cost_usd)} · {formatTokens(u.total_tokens)}
        {$t('tok')}
      </div>
    </div>
  {:else}
    <span class="text-ink-muted table-mode:hidden">{$t('No requests today')}</span>
    <span class="hidden text-ink-muted table-mode:inline" title={$t('No traffic today')}>—</span>
  {/if}
{/snippet}

{#snippet cell(key: ApiKeyView, column: DataColumn)}
  {#if column.id === 'name'}
    {@render nameCell(key)}
  {:else if column.id === 'tags'}
    <KeyTags {key} />
  {:else if column.id === 'usage'}
    {@render usageCell(key)}
  {:else if column.id === 'status'}
    <KeyStatus {key} />
  {/if}
{/snippet}

{#snippet rowMenu(key: ApiKeyView)}
  <KeyActionsMenuItems {key} {dialogs} onconnect={() => (showConnect = true)} />
{/snippet}

<Page
  title={$t('API Keys')}
  description={$t(
    'An API key authenticates a client and can be restricted to a specific set of lanes. Keys authenticate by hash; recoverable rows can be revealed or rotated from this page.',
  )}
  testid="keys-page"
  canvas
>
  {#snippet secondary()}
    <button type="button" class="btn-secondary" onclick={() => (showConnect = true)}
      >{$t('Connect a client')}</button
    >
  {/snippet}
  {#snippet primary()}
    <button type="button" class="btn-primary" onclick={() => (showCreate = true)}
      >{$t('New key')}</button
    >
  {/snippet}

  <KeyDialogs
    bind:this={dialogs}
    {lanes}
    findKey={(id) => keys.find((k) => k.key_id === id)}
    onchange={onChange}
    onremove={onRemove}
  />

  {#if showCreate}
    <CreateKeyDialog {lanes} oncreated={onCreated} onclose={() => (showCreate = false)} />
  {/if}

  {#if showConnect}
    <ConnectClientDialog onclose={() => (showConnect = false)} />
  {/if}

  <!-- Canvas + two cards: the toolbar (search, status, sort; the count on the right, a phone gets
       one Filters button instead), then the keys. The list card owns its edges. -->
  <CardGrid testid="keys-grid">
    {#if keys.length === 0}
      <Card>
        <EmptyState
          title={$t(
            'No API keys yet. Create one to let a client authenticate against the gateway.',
          )}
        />
      </Card>
    {:else}
      <Card padding="none" testid="keys-list-card">
        <div
          class="border-b border-border-hair px-[var(--space-card)] py-3"
          data-testid="keys-toolbar-card"
        >
          <Toolbar
            testid="keys-toolbar"
            activeCount={activeFilterCount}
            filtersLabel={$t('Filter')}
            closeLabel={$t('Close')}
          >
            {#snippet start()}
              <input
                data-testid="keys-search"
                class="input w-full sm:w-72"
                type="search"
                autocomplete="off"
                aria-label={$t('Search keys')}
                placeholder={$t('Search by name or prefix')}
                bind:value={q}
                oninput={onSearchInput}
              />
              <Segmented
                data-testid="keys-status"
                label={$t('Status')}
                bind:value={status}
                options={statusOptions}
                onchange={syncUrl}
              />
              <Select
                data-testid="keys-sort"
                aria-label={$t('Sort by')}
                bind:value={sort}
                options={sortOptions}
                onchange={syncUrl}
              />
            {/snippet}
            {#snippet end()}
              <h2 class="text-body font-semibold tabular-nums text-ink" data-testid="keys-count">
                {filtered
                  ? $t('{shown} of {total} keys', { shown: visible.length, total: keys.length })
                  : $t('{n} keys', { n: keys.length })}
              </h2>
              {#if filtered}
                <button type="button" class="link-inline" onclick={clearFilters}
                  >{$t('Clear filters')}</button
                >
              {/if}
            {/snippet}
          </Toolbar>
        </div>
        <DataTable
          {columns}
          rows={visible}
          rowKey={(key) => key.key_id}
          rowHref={(key) => detailHref(key.key_id)}
          {cell}
          {rowMenu}
          rowMenuLabel={$t('More actions')}
          rowMenuTestid={() => 'key-menu'}
          rowMenuPanelTestid={() => 'key-actions-panel'}
          rowMenuClass="w-56"
          rowHasMenu={(key) => keyActionsFor(key).reveal}
          rowTestid={() => 'key-row'}
          stackBelow="mid"
          phoneLines
          testid="keys-table"
        >
          {#snippet empty()}
            <div data-testid="keys-no-match" class="p-[var(--space-card)]">
              <EmptyState title={$t('No keys match these filters.')}>
                {#snippet action()}
                  <button type="button" class="link-inline" onclick={clearFilters}
                    >{$t('Clear filters')}</button
                  >
                {/snippet}
              </EmptyState>
            </div>
          {/snippet}
        </DataTable>
      </Card>
    {/if}
  </CardGrid>
</Page>
