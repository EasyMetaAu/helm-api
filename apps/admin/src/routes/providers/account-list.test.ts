import { describe, expect, it } from 'vitest';
import {
  type AccountListRow,
  DEFAULT_PROVIDER_LIST_FILTERS,
  everyGroupIsSingle,
  familyOf,
  filterAndSortRows,
  LOW_QUOTA_PERCENT,
  mostConstrainedWindow,
  parseProviderListFilters,
  statusCounts,
  providerListFiltersToSearch,
} from './account-list';

const row = (over: Partial<AccountListRow> & { id: string }): AccountListRow => ({
  family: familyOf('other', over.id),
  kind: 'subscription',
  name: over.id,
  priority: 50,
  statusGroup: 'ok',
  remainingPercent: null,
  tokens: 0,
  requests: 0,
  searchText: over.id,
  ...over,
});

describe('provider account list', () => {
  it('groups accounts by provider family by default: Claude, then OpenAI, subscriptions before keys', () => {
    const rows = [
      row({ id: 'kimi-key', kind: 'key', family: familyOf('kimi', 'Kimi') }),
      row({ id: 'openai-key', kind: 'key', family: familyOf('openai', 'OpenAI') }),
      row({
        id: 'zenmux-claude',
        kind: 'key',
        family: familyOf('zenmux-anthropic', 'zenmux-anthropic'),
      }),
      row({
        id: 'codex-a',
        kind: 'subscription',
        family: familyOf('openai-codex', 'ChatGPT Plus/Pro (Codex)'),
      }),
      row({ id: 'claude-api', kind: 'key', family: familyOf('anthropic-api', 'Claude') }),
      row({ id: 'bailian', kind: 'key', family: familyOf('bailian', 'bailian') }),
      row({
        id: 'claude-sub',
        kind: 'subscription',
        family: familyOf('anthropic', 'Anthropic (Claude Pro/Max)'),
      }),
      row({ id: 'gemini', kind: 'key', family: familyOf('zenmux-vertex', 'zenmux-vertex') }),
    ];
    expect(filterAndSortRows(rows, DEFAULT_PROVIDER_LIST_FILTERS).map((r) => r.id)).toEqual([
      'claude-sub',
      'claude-api',
      'zenmux-claude',
      'codex-a',
      'openai-key',
      'gemini',
      'kimi-key',
      'bailian',
    ]);
    expect(familyOf('anthropic', 'x').label).toBe('Claude');
    expect(familyOf('openai-responses', 'x').label).toBe('OpenAI');
  });

  it('orders names naturally: Key 7 before Key 10, by group and by name', () => {
    const rows = ['Key 10', 'Key 7', 'Key 9'].map((id) => row({ id, kind: 'key' }));
    const names = (list: AccountListRow[]) => list.map((r) => r.name);
    expect(names(filterAndSortRows(rows, DEFAULT_PROVIDER_LIST_FILTERS))).toEqual([
      'Key 7',
      'Key 9',
      'Key 10',
    ]);
    expect(
      names(filterAndSortRows(rows, { ...DEFAULT_PROVIDER_LIST_FILTERS, sort: 'name' })),
    ).toEqual(['Key 7', 'Key 9', 'Key 10']);
  });

  it('knows when every vendor group holds exactly one account (then no group headers)', () => {
    const one = (id: string, label: string) => row({ id, family: familyOf(id, label) });
    expect(everyGroupIsSingle([one('kimi', 'Kimi'), one('minimax', 'MiniMax')])).toBe(true);
    expect(everyGroupIsSingle([one('kimi', 'Kimi'), one('kimi2', 'Kimi')])).toBe(false);
    expect(everyGroupIsSingle([])).toBe(false);
  });

  it('sorts subscription and API key accounts together by priority, then name', () => {
    const rows = [
      row({ id: 'codex-b', kind: 'subscription', priority: 30 }),
      row({ id: 'openai-key', kind: 'key', priority: 20 }),
      row({ id: 'codex-a', kind: 'subscription', priority: 10 }),
      row({ id: 'local', kind: 'keyless', priority: null }),
      row({ id: 'aaa-key', kind: 'key', priority: 20 }),
    ];
    expect(
      filterAndSortRows(rows, { ...DEFAULT_PROVIDER_LIST_FILTERS, sort: 'priority' }).map(
        (r) => r.id,
      ),
    ).toEqual(['codex-a', 'aaa-key', 'openai-key', 'codex-b', 'local']);
  });

  it('filters by type, status and search text', () => {
    const rows = [
      row({ id: 'a', kind: 'subscription', statusGroup: 'attention', searchText: 'Claude max' }),
      row({ id: 'b', kind: 'key', statusGroup: 'ok', searchText: 'deepseek' }),
      row({ id: 'c', kind: 'key', statusGroup: 'paused', searchText: 'OpenAI' }),
    ];
    const base = DEFAULT_PROVIDER_LIST_FILTERS;
    expect(filterAndSortRows(rows, { ...base, type: 'key' }).map((r) => r.id)).toEqual(['b', 'c']);
    expect(filterAndSortRows(rows, { ...base, status: 'attention' }).map((r) => r.id)).toEqual([
      'a',
    ]);
    expect(filterAndSortRows(rows, { ...base, q: ' openai ' }).map((r) => r.id)).toEqual(['c']);
  });

  it('sorts by remaining quota with unknown values last in both directions', () => {
    const rows = [
      row({ id: 'none', remainingPercent: null }),
      row({ id: 'low', remainingPercent: 5 }),
      row({ id: 'high', remainingPercent: 90 }),
    ];
    const f = DEFAULT_PROVIDER_LIST_FILTERS;
    expect(filterAndSortRows(rows, { ...f, sort: 'remaining' }).map((r) => r.id)).toEqual([
      'low',
      'high',
      'none',
    ]);
    expect(
      filterAndSortRows(rows, { ...f, sort: 'remaining', dir: 'desc' }).map((r) => r.id),
    ).toEqual(['high', 'low', 'none']);
  });

  it('round-trips filters through the URL and omits defaults', () => {
    expect(providerListFiltersToSearch(DEFAULT_PROVIDER_LIST_FILTERS)).toBe('');
    const f = {
      q: 'codex',
      type: 'subscription',
      status: 'attention',
      sort: 'calls',
      dir: 'desc',
      upstreamAll: true,
    };
    expect(DEFAULT_PROVIDER_LIST_FILTERS.sort).toBe('group');
    const qs = providerListFiltersToSearch(f as typeof DEFAULT_PROVIDER_LIST_FILTERS);
    expect(parseProviderListFilters(new URLSearchParams(qs))).toEqual(f);
  });

  it('ignores unknown URL values instead of failing', () => {
    expect(parseProviderListFilters(new URLSearchParams('type=x&status=y&sort=z&dir=up'))).toEqual(
      DEFAULT_PROVIDER_LIST_FILTERS,
    );
  });

  it('picks the quota window with the least room left', () => {
    expect(
      mostConstrainedWindow([
        { key: '5h', usedPercent: 8 },
        { key: '7d', usedPercent: 84 },
        { key: '7d-fable', usedPercent: 0 },
      ])?.key,
    ).toBe('7d');
    expect(mostConstrainedWindow([])).toBeNull();
  });

  it('puts accounts that need action at the top of their vendor group, keeping the groups', () => {
    const claude = familyOf('anthropic', 'Claude');
    const openai = familyOf('openai', 'OpenAI');
    const rows = [
      row({ id: 'claude-ok', family: claude, priority: 1 }),
      row({ id: 'claude-low', family: claude, priority: 2, remainingPercent: LOW_QUOTA_PERCENT }),
      row({ id: 'claude-out', family: claude, priority: 3, statusGroup: 'attention' }),
      row({ id: 'claude-paused', family: claude, priority: 0, statusGroup: 'paused' }),
      row({ id: 'openai-ok', family: openai, priority: 1 }),
      row({ id: 'openai-bad', family: openai, priority: 9, statusGroup: 'attention' }),
    ];
    expect(filterAndSortRows(rows, DEFAULT_PROVIDER_LIST_FILTERS).map((r) => r.id)).toEqual([
      'claude-out',
      'claude-low',
      'claude-paused',
      'claude-ok',
      'openai-bad',
      'openai-ok',
    ]);
  });

  it('keeps an explicit sort exactly as asked (attention-first applies to the default grouping only)', () => {
    const rows = [
      row({ id: 'a', priority: 1 }),
      row({ id: 'b', priority: 2, statusGroup: 'attention' }),
    ];
    expect(
      filterAndSortRows(rows, { ...DEFAULT_PROVIDER_LIST_FILTERS, sort: 'priority' }).map(
        (r) => r.id,
      ),
    ).toEqual(['a', 'b']);
  });

  it('counts accounts per status for the summary bar, ignoring the status filter itself', () => {
    const rows = [
      row({ id: 'a', statusGroup: 'ok' }),
      row({ id: 'b', statusGroup: 'ok', kind: 'key' }),
      row({ id: 'c', statusGroup: 'attention' }),
      row({ id: 'd', statusGroup: 'paused', kind: 'key' }),
    ];
    const base = DEFAULT_PROVIDER_LIST_FILTERS;
    expect(statusCounts(rows, base)).toEqual({ all: 4, ok: 2, attention: 1, paused: 1, unset: 0 });
    // Type and search narrow the counts; the chosen status does not.
    expect(statusCounts(rows, { ...base, type: 'key', status: 'ok' })).toEqual({
      all: 2,
      ok: 1,
      attention: 0,
      paused: 1,
      unset: 0,
    });
  });

  it('keeps the upstream card’s "show every account" choice in the URL as upstream=all', () => {
    const filters = parseProviderListFilters(new URLSearchParams('upstream=all&q=a'));
    expect(filters.upstreamAll).toBe(true);
    expect(providerListFiltersToSearch(filters)).toBe('q=a&upstream=all');
    expect(parseProviderListFilters(new URLSearchParams('')).upstreamAll).toBe(false);
    expect(providerListFiltersToSearch({ ...filters, upstreamAll: false })).toBe('q=a');
  });

  describe('connections that are not configured', () => {
    const rows = [
      row({ id: 'working' }),
      row({ id: 'no-key', kind: 'key', statusGroup: 'unset' }),
      row({ id: 'no-key-2', kind: 'key', statusGroup: 'unset' }),
    ];

    it('leaves them out of the default list and out of its count', () => {
      expect(filterAndSortRows(rows, DEFAULT_PROVIDER_LIST_FILTERS).map((r) => r.id)).toEqual([
        'working',
      ]);
      expect(statusCounts(rows, DEFAULT_PROVIDER_LIST_FILTERS)).toEqual({
        all: 1,
        ok: 1,
        attention: 0,
        paused: 0,
        unset: 2,
      });
    });

    it('lists only them for status=unset, which round-trips through the URL', () => {
      const filters = parseProviderListFilters(new URLSearchParams('status=unset'));
      expect(filters.status).toBe('unset');
      expect(filterAndSortRows(rows, filters).map((r) => r.id)).toEqual(['no-key', 'no-key-2']);
      expect(providerListFiltersToSearch(filters)).toBe('status=unset');
    });
  });
});
