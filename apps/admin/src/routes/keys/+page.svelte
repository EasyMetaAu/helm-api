<script lang="ts">
  import { PageHeader, Segmented, Select, Sheet } from '@helm/ui';
  import { onDestroy, untrack } from 'svelte';
  import { goto } from '$app/navigation';
  import { base } from '$app/paths';
  import { page } from '$app/stores';
  import type { ApiKeyView, KeyUsage } from '$lib/api/keys.js';
  import ConnectClientDialog from '$lib/components/ConnectClientDialog.svelte';
  import CreateKeyDialog from '$lib/components/CreateKeyDialog.svelte';
  import KeyActionsMenu from '$lib/components/KeyActionsMenu.svelte';
  import KeyDialogs from '$lib/components/KeyDialogs.svelte';
  import KeyStatus from '$lib/components/KeyStatus.svelte';
  import KeyTags from '$lib/components/KeyTags.svelte';
  import { formatCount, formatTokens, formatUsd } from '$lib/format.js';
  import { enumLabel } from '$lib/format/enum-labels.js';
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
  let filterOpen = $state(false);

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

  // ── Rows ──────────────────────────────────────────────────────────────────────────
  // The whole row opens the key's page, except a click on an inner control (the name link,
  // the "⋯" button) which handles itself.
  function onRowClick(event: MouseEvent, keyId: string): void {
    if ((event.target as HTMLElement).closest('a, button, [role="dialog"]')) return;
    void goto(detailHref(keyId));
  }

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

<section class="page @container">
  <PageHeader
    title={$t('API Keys')}
    description={$t(
      'An API key authenticates a client and can be restricted to a specific set of lanes. Keys authenticate by hash; recoverable rows can be revealed or rotated from this page.',
    )}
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
  </PageHeader>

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

  {#if keys.length === 0}
    <div class="empty-state">
      <p>{$t('No API keys yet. Create one to let a client authenticate against the gateway.')}</p>
    </div>
  {:else}
    <!-- Toolbar: search always; status and sort inline on a laptop, in a sheet on a phone. -->
    <div class="flex flex-wrap items-center gap-2" data-testid="keys-toolbar">
      <div class="relative min-w-48 flex-1 md:max-w-sm">
        <input
          data-testid="keys-search"
          class="input pr-3"
          type="search"
          autocomplete="off"
          aria-label={$t('Search keys')}
          placeholder={$t('Search by name or prefix')}
          bind:value={q}
          oninput={onSearchInput}
        />
      </div>
      <div class="max-md:hidden">
        <Segmented
          data-testid="keys-status"
          label={$t('Status')}
          bind:value={status}
          options={statusOptions}
          onchange={syncUrl}
        />
      </div>
      <div class="max-md:hidden">
        <Select
          data-testid="keys-sort"
          aria-label={$t('Sort by')}
          bind:value={sort}
          options={sortOptions}
          onchange={syncUrl}
        />
      </div>
      <button
        type="button"
        data-testid="keys-filter-open"
        class="btn-secondary md:hidden"
        onclick={() => (filterOpen = true)}
      >
        {$t('Filter')}{status !== 'all' || sort !== 'oldest' ? ' •' : ''}
      </button>
    </div>

    {#if filterOpen}
      <Sheet label={$t('Filter')} closeLabel={$t('Close')} onclose={() => (filterOpen = false)}>
        <div class="flex flex-col gap-4 pb-2">
          <div class="field">
            <span class="field-label">{$t('Status')}</span>
            <Segmented
              data-testid="keys-status-sheet"
              label={$t('Status')}
              bind:value={status}
              options={statusOptions}
              onchange={syncUrl}
            />
          </div>
          <div class="field">
            <span class="field-label">{$t('Sort by')}</span>
            <Select
              data-testid="keys-sort-sheet"
              aria-label={$t('Sort by')}
              bind:value={sort}
              fullWidth
              options={sortOptions}
              onchange={syncUrl}
            />
          </div>
          <button type="button" class="btn-primary" onclick={() => (filterOpen = false)}
            >{$t('Done')}</button
          >
        </div>
      </Sheet>
    {/if}

    {#if filtered}
      <p class="text-sm text-ink-muted" data-testid="keys-count">
        {$t('{shown} of {total} keys', { shown: visible.length, total: keys.length })}
        <button type="button" class="link-inline ml-2" onclick={clearFilters}
          >{$t('Clear filters')}</button
        >
      </p>
    {/if}

    {#if visible.length === 0}
      <div class="empty-state" data-testid="keys-no-match">
        <p class="font-medium text-ink-body">{$t('No keys match these filters.')}</p>
        <button type="button" class="link-inline mt-1" onclick={clearFilters}
          >{$t('Clear filters')}</button
        >
      </div>
    {:else}
      <div class="cards-table-frame mid overflow-visible">
        <table class="cards-table">
          <thead class="table-head">
            <tr>
              <th class="px-3 py-2 table-mode:w-[28%]">{$t('Name')}</th>
              {#if showRestrictions}
                <th class="px-3 py-2">{$t('Restrictions')}</th>
              {/if}
              <th class="px-3 py-2 table-mode:w-56">{$t('Usage (today)')}</th>
              <th class="px-3 py-2 table-mode:w-32">{$t('Status')}</th>
              <th class="px-3 py-2 table-mode:w-14"></th>
            </tr>
          </thead>
          <tbody>
            {#each visible as key (key.key_id)}
              {@const u = usageById.get(key.key_id)}
              <!-- The name link is the keyboard path; the row click is the pointer shortcut. -->
              <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
              <tr
                data-testid="key-row"
                class="cursor-pointer items-start hover:bg-slate-50"
                onclick={(e) => onRowClick(e, key.key_id)}
              >
                <td data-label={$t('Name')} class="px-3 py-2">
                  <a class="link-inline font-medium" href={detailHref(key.key_id)}>
                    {#if key.name}
                      <span class="text-ink-strong">{key.name}</span>
                    {:else}
                      <span class="text-ink-muted">{$t('Unnamed')}</span>
                    {/if}
                  </a>
                  <code class="block font-mono text-xs text-ink-muted">{key.prefix}</code>
                  {#if key.role === 'root'}
                    <p
                      data-testid="root-warning"
                      class="mt-1 whitespace-normal table-mode:max-w-56 text-xs text-amber-700"
                    >
                      <span class="badge-warning">{$t(enumLabel('role', key.role))}</span>
                      {$t('Management plane only — do not feed production traffic.')}
                    </p>
                  {/if}
                </td>
                {#if showRestrictions}
                  <!-- An unrestricted key has no caption and no padding in the card layout. -->
                  <td
                    data-label={hasRestrictions(key) ? $t('Restrictions') : undefined}
                    class="table-mode:whitespace-normal table-mode:px-3 table-mode:py-2 {hasRestrictions(
                      key,
                    )
                      ? 'px-3 py-2'
                      : 'p-0'}"
                  >
                    <KeyTags {key} />
                  </td>
                {/if}
                <td data-label={$t('Usage (today)')} class="px-3 py-2 text-ink-muted">
                  {#if u}
                    <div class="tabular-nums text-ink-body">
                      {formatCount(u.requests)}
                      {$t('req')}{#if u.error_count > 0}
                        · <span class="text-danger-fg"
                          >{formatCount(u.error_count)}
                          {$t('err')}</span
                        >{/if}
                    </div>
                    <div class="text-xs tabular-nums">
                      {formatUsd(u.cost_usd)} · {formatTokens(u.total_tokens)}
                      {$t('tok')}
                    </div>
                  {:else}
                    <span title={$t('No traffic today')}>—</span>
                  {/if}
                </td>
                <td data-label={$t('Status')} class="px-3 py-2">
                  <KeyStatus {key} />
                </td>
                <td
                  class="col-span-full px-3 py-0 table-mode:col-auto table-mode:py-2 table-mode:text-right"
                >
                  <div class="flex items-center justify-end">
                    <KeyActionsMenu {key} {dialogs} onconnect={() => (showConnect = true)} />
                  </div>
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
  {/if}
</section>
