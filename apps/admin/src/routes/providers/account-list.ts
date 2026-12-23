// One list for every upstream account on the Providers page: subscription logins,
// API key accounts and key-free connections share the same row shape, so filtering,
// sorting and the URL state are decided here once, as pure functions.

export type AccountKind = 'subscription' | 'key' | 'keyless';
/** `unset`: a connection with no key at all. It is left out of the default list. */
export type StatusGroup = 'ok' | 'attention' | 'paused' | 'unset';
export type SortKey = 'group' | 'priority' | 'name' | 'remaining' | 'used' | 'calls';
export type SortDir = 'asc' | 'desc';

/** Which model vendor an account belongs to, so related accounts list together. */
export interface ProviderFamily {
  label: string;
  order: number;
}

// Known vendors in the order people look for them; anything else sorts by name after.
const FAMILIES: Array<[RegExp, string]> = [
  [/anthropic|claude/i, 'Claude'],
  [/openai|codex|gpt/i, 'OpenAI'],
  [/gemini|google|vertex/i, 'Gemini'],
  [/xai|grok/i, 'Grok'],
  [/kimi|moonshot/i, 'Kimi'],
  [/deepseek/i, 'DeepSeek'],
];

export function familyOf(providerId: string, label: string): ProviderFamily {
  for (const [i, [pattern, name]] of FAMILIES.entries()) {
    if (pattern.test(providerId)) return { label: name, order: i };
  }
  return { label, order: FAMILIES.length };
}

/**
 * The vendor of an API key connection. It is the one its id names; the protocol it speaks is no
 * vendor ("openai" also means any OpenAI-compatible service), so it must not pull Kimi or
 * MiniMax under OpenAI. Only the Anthropic protocol (one vendor) still groups under Claude.
 */
export function keyFamily(id: string, protocol: string, label: string): ProviderFamily {
  const byId = familyOf(id, label);
  return byId.label === label && protocol === 'anthropic' ? familyOf(protocol, label) : byId;
}

const KIND_ORDER: Record<AccountKind, number> = { subscription: 0, key: 1, keyless: 2 };

export interface AccountListRow {
  id: string;
  family: ProviderFamily;
  kind: AccountKind;
  name: string;
  /** Lower is preferred. `null` for rows that take no part in scheduling. */
  priority: number | null;
  statusGroup: StatusGroup;
  /** Remaining share of the tightest quota window, 0–100; `null` when unknown. */
  remainingPercent: number | null;
  tokens: number;
  requests: number;
  searchText: string;
}

export interface ProviderListFilters {
  q: string;
  type: 'all' | AccountKind;
  status: 'all' | StatusGroup;
  sort: SortKey;
  dir: SortDir;
  /** The upstream-usage card also lists the accounts that have no usage (`upstream=all`). */
  upstreamAll: boolean;
}

export const DEFAULT_PROVIDER_LIST_FILTERS: ProviderListFilters = {
  q: '',
  type: 'all',
  status: 'all',
  sort: 'group',
  dir: 'asc',
  upstreamAll: false,
};

const KINDS: readonly AccountKind[] = ['subscription', 'key', 'keyless'];
const GROUPS: readonly StatusGroup[] = ['ok', 'attention', 'paused', 'unset'];
const SORTS: readonly SortKey[] = ['group', 'priority', 'name', 'remaining', 'used', 'calls'];

const oneOf = <T extends string>(values: readonly T[], raw: string | null): T | undefined =>
  values.find((value) => value === raw);

export function parseProviderListFilters(sp: URLSearchParams): ProviderListFilters {
  const d = DEFAULT_PROVIDER_LIST_FILTERS;
  return {
    q: sp.get('q')?.trim() ?? d.q,
    type: oneOf(KINDS, sp.get('type')) ?? d.type,
    status: oneOf(GROUPS, sp.get('status')) ?? d.status,
    sort: oneOf(SORTS, sp.get('sort')) ?? d.sort,
    dir: sp.get('dir') === 'desc' ? 'desc' : d.dir,
    upstreamAll: sp.get('upstream') === 'all',
  };
}

export function providerListFiltersToSearch(f: ProviderListFilters): string {
  const qs = new URLSearchParams();
  const d = DEFAULT_PROVIDER_LIST_FILTERS;
  if (f.q.trim()) qs.set('q', f.q.trim());
  if (f.type !== d.type) qs.set('type', f.type);
  if (f.status !== d.status) qs.set('status', f.status);
  if (f.sort !== d.sort) qs.set('sort', f.sort);
  if (f.dir !== d.dir) qs.set('dir', f.dir);
  if (f.upstreamAll) qs.set('upstream', 'all');
  return qs.toString();
}

/** A normal account with this little quota left (or less) is worth a look before it runs dry. */
export const LOW_QUOTA_PERCENT = 10;

/** 0 = needs action now, 1 = about to, 2 = fine or deliberately paused. Order only; never filters. */
function attentionRank(row: AccountListRow): number {
  if (row.statusGroup === 'attention') return 0;
  if (
    row.statusGroup === 'ok' &&
    row.remainingPercent !== null &&
    row.remainingPercent <= LOW_QUOTA_PERCENT
  ) {
    return 1;
  }
  return 2;
}

function compareGroup(a: AccountListRow, b: AccountListRow): number {
  return (
    a.family.order - b.family.order ||
    natural(a.family.label, b.family.label) ||
    attentionRank(a) - attentionRank(b) ||
    KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
    (a.priority ?? Number.MAX_SAFE_INTEGER) - (b.priority ?? Number.MAX_SAFE_INTEGER)
  );
}

function sortValue(row: AccountListRow, key: SortKey): number | string | null {
  switch (key) {
    case 'group':
      return 0;
    case 'priority':
      return row.priority;
    case 'name':
      return row.name.toLocaleLowerCase();
    case 'remaining':
      return row.remainingPercent;
    case 'used':
      return row.tokens;
    case 'calls':
      return row.requests;
  }
}

export function filterAndSortRows<T extends AccountListRow>(
  rows: T[],
  f: ProviderListFilters,
): T[] {
  const needle = f.q.trim().toLocaleLowerCase();
  const sign = f.dir === 'desc' ? -1 : 1;
  return rows
    .filter(
      (row) =>
        (f.type === 'all' || row.kind === f.type) &&
        (f.status === 'all' ? row.statusGroup !== 'unset' : row.statusGroup === f.status) &&
        (!needle || row.searchText.toLocaleLowerCase().includes(needle)),
    )
    .sort((a, b) => {
      if (f.sort === 'group') {
        return compareGroup(a, b) * sign || byName(a, b);
      }
      const av = sortValue(a, f.sort);
      const bv = sortValue(b, f.sort);
      // Unknown values (no quota, no scheduling) always sink to the bottom.
      if (av !== bv) {
        if (av === null) return 1;
        if (bv === null) return -1;
        if (typeof av === 'string' && typeof bv === 'string') return natural(av, bv) * sign;
        return (av < bv ? -1 : 1) * sign;
      }
      return byName(a, b);
    });
}

/** Numbers inside names count as numbers: "Key 7" comes before "Key 10". */
const natural = (a: string, b: string): number => a.localeCompare(b, undefined, { numeric: true });
const byName = (a: AccountListRow, b: AccountListRow): number =>
  natural(a.name, b.name) || natural(a.id, b.id);

/**
 * True when every vendor group in the list holds exactly one account. A header above a lone
 * row only repeats its name, so the list is drawn flat then.
 */
export function everyGroupIsSingle(rows: Array<{ family: ProviderFamily }>): boolean {
  if (rows.length === 0) return false;
  return new Set(rows.map((row) => row.family.label)).size === rows.length;
}

export interface StatusCounts {
  all: number;
  ok: number;
  attention: number;
  paused: number;
  /** Connections without a key; they are not part of `all`. */
  unset: number;
}

/**
 * How many accounts fall in each status, for the summary bar. Type and search narrow the
 * counts, the chosen status does not — so every chip shows what clicking it would list.
 */
export function statusCounts(rows: AccountListRow[], f: ProviderListFilters): StatusCounts {
  const counts: StatusCounts = { all: 0, ok: 0, attention: 0, paused: 0, unset: 0 };
  for (const row of filterAndSortRows(rows, { ...f, status: 'all' })) {
    counts.all += 1;
    counts[row.statusGroup] += 1;
  }
  counts.unset = filterAndSortRows(rows, { ...f, status: 'unset' }).length;
  return counts;
}

/** The quota window with the least room left — the one that limits the account first. */
export function mostConstrainedWindow<W extends { usedPercent: number }>(windows: W[]): W | null {
  let worst: W | null = null;
  for (const w of windows) {
    if (!Number.isFinite(w.usedPercent)) continue;
    if (worst === null || w.usedPercent > worst.usedPercent) worst = w;
  }
  return worst;
}
