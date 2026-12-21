// Search, status filter and sort for the API keys list. All of it runs in the browser
// over the keys the page already loaded (the keys API has no query), and all of it lives
// in the URL (`?q=&sort=&status=`) so a refresh, the back button and a copied link bring
// back the same view. Pure functions: no framework, no clock.

import type { ApiKeyView, KeyUsage } from '$lib/api/keys.js';

// `oldest` is the order the API returns (the order the keys were made) and the default;
// `newest` is its reverse. The usage sorts use TODAY's numbers, the same ones the list shows.
export const KEY_SORTS = ['oldest', 'newest', 'requests', 'cost', 'errors', 'name'] as const;
export type KeySort = (typeof KEY_SORTS)[number];

export const KEY_STATUS_FILTERS = ['all', 'active', 'disabled', 'revoked'] as const;
export type KeyStatusFilter = (typeof KEY_STATUS_FILTERS)[number];

export type KeyStatus = Exclude<KeyStatusFilter, 'all'>;

export interface KeyListState {
  q: string;
  sort: KeySort;
  status: KeyStatusFilter;
}

export const DEFAULT_KEY_LIST: KeyListState = { q: '', sort: 'oldest', status: 'all' };

export function parseKeyListState(sp: URLSearchParams): KeyListState {
  const sort = sp.get('sort');
  const status = sp.get('status');
  return {
    q: sp.get('q')?.trim() ?? '',
    sort: (KEY_SORTS as readonly string[]).includes(sort ?? '')
      ? (sort as KeySort)
      : DEFAULT_KEY_LIST.sort,
    status: (KEY_STATUS_FILTERS as readonly string[]).includes(status ?? '')
      ? (status as KeyStatusFilter)
      : DEFAULT_KEY_LIST.status,
  };
}

export function keyListStateToSearch(state: KeyListState): string {
  const qs = new URLSearchParams();
  const q = state.q.trim();
  if (q) qs.set('q', q);
  if (state.sort !== DEFAULT_KEY_LIST.sort) qs.set('sort', state.sort);
  if (state.status !== DEFAULT_KEY_LIST.status) qs.set('status', state.status);
  return qs.toString();
}

/** Revoked (permanent) wins over disabled (a reversible pause). */
export function keyStatusOf(key: Pick<ApiKeyView, 'disabled' | 'suspended'>): KeyStatus {
  if (key.disabled) return 'revoked';
  if (key.suspended) return 'disabled';
  return 'active';
}

function matches(key: ApiKeyView, needle: string): boolean {
  return (
    (key.name ?? '').toLowerCase().includes(needle) || key.prefix.toLowerCase().includes(needle)
  );
}

export function filterAndSortKeys(
  keys: readonly ApiKeyView[],
  usageById: ReadonlyMap<string, KeyUsage>,
  state: KeyListState,
): ApiKeyView[] {
  const needle = state.q.trim().toLowerCase();
  const rows = keys
    .map((key, index) => ({ key, index }))
    .filter(
      ({ key }) =>
        (state.status === 'all' || keyStatusOf(key) === state.status) &&
        (needle === '' || matches(key, needle)),
    );

  // A key with no traffic today has no usage row; every number below reads it as zero.
  const metric = (key: ApiKeyView): number => {
    const u = usageById.get(key.key_id);
    if (state.sort === 'requests') return u?.requests ?? 0;
    if (state.sort === 'errors') return u?.error_count ?? 0;
    if (state.sort === 'cost') return u?.cost_usd ?? 0;
    return 0;
  };

  rows.sort((a, b) => {
    switch (state.sort) {
      case 'newest':
        return b.index - a.index;
      case 'requests':
      case 'errors':
      case 'cost':
        return metric(b.key) - metric(a.key) || a.index - b.index;
      case 'name': {
        // Unnamed keys have nothing to sort by, so they go last.
        const an = a.key.name;
        const bn = b.key.name;
        if (an === null || bn === null) return an === bn ? a.index - b.index : an === null ? 1 : -1;
        return an.localeCompare(bn) || a.index - b.index;
      }
      default:
        return a.index - b.index;
    }
  });
  return rows.map((r) => r.key);
}
