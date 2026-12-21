import { describe, expect, it } from 'vitest';
import type { ApiKeyView, KeyUsage } from '$lib/api/keys.js';
import {
  DEFAULT_KEY_LIST,
  filterAndSortKeys,
  keyListStateToSearch,
  keyStatusOf,
  parseKeyListState,
} from './key-list.js';

function key(keyId: string, overrides: Partial<ApiKeyView> = {}): ApiKeyView {
  return {
    key_id: keyId,
    prefix: `helm_live_${keyId}`,
    role: 'user',
    name: null,
    allowed_lanes: null,
    allow_custom_model: false,
    blocked_models: null,
    allow_fast_mode: false,
    disabled: false,
    rate_limit_rpm: null,
    rate_limit_tpm: null,
    budget_requests: null,
    budget_tokens: null,
    budget_spend_usd: null,
    budget_window_seconds: null,
    over_budget_behavior: 'degrade',
    degrade_lane: null,
    concurrency_limit: null,
    memory_mode: 'off',
    memory_project_id: null,
    memory_thread_source: 'header',
    request_content_mode: null,
    max_reasoning_effort: null,
    ...overrides,
  };
}

function usage(keyId: string, o: Partial<KeyUsage> = {}): KeyUsage {
  return { key_id: keyId, requests: 0, error_count: 0, cost_usd: null, total_tokens: 0, ...o };
}

const sp = (q: string) => new URLSearchParams(q);

describe('key list URL state', () => {
  it('defaults to no search, oldest first, every status', () => {
    expect(parseKeyListState(sp(''))).toEqual(DEFAULT_KEY_LIST);
    expect(DEFAULT_KEY_LIST).toEqual({ q: '', sort: 'oldest', status: 'all' });
  });

  it('reads q, sort and status; falls back on garbage', () => {
    expect(parseKeyListState(sp('q=%20prod%20&sort=cost&status=revoked'))).toEqual({
      q: 'prod',
      sort: 'cost',
      status: 'revoked',
    });
    expect(parseKeyListState(sp('sort=bogus&status=nope'))).toEqual(DEFAULT_KEY_LIST);
  });

  it('writes only what differs from the default, so a clean list has a clean URL', () => {
    expect(keyListStateToSearch(DEFAULT_KEY_LIST)).toBe('');
    expect(keyListStateToSearch({ q: 'prod', sort: 'errors', status: 'active' })).toBe(
      'q=prod&sort=errors&status=active',
    );
  });

  it('round-trips', () => {
    const state = { q: 'a b', sort: 'name' as const, status: 'disabled' as const };
    expect(parseKeyListState(sp(keyListStateToSearch(state)))).toEqual(state);
  });
});

describe('keyStatusOf', () => {
  it('revoked beats disabled beats active', () => {
    expect(keyStatusOf(key('a'))).toBe('active');
    expect(keyStatusOf(key('a', { suspended: true }))).toBe('disabled');
    expect(keyStatusOf(key('a', { suspended: true, disabled: true }))).toBe('revoked');
  });
});

describe('filterAndSortKeys', () => {
  const keys = [
    key('k1', { name: 'Zeta service' }),
    key('k2', { name: 'alpha bot', suspended: true }),
    key('k3', { name: null }),
    key('k4', { name: 'Beta', disabled: true }),
  ];
  const usageById = new Map<string, KeyUsage>([
    ['k1', usage('k1', { requests: 5, error_count: 0, cost_usd: 0.5 })],
    ['k2', usage('k2', { requests: 50, error_count: 9, cost_usd: 0.1 })],
    ['k3', usage('k3', { requests: 7, error_count: 1, cost_usd: null })],
  ]);
  const ids = (list: ApiKeyView[]) => list.map((k) => k.key_id);
  const run = (patch: Partial<typeof DEFAULT_KEY_LIST>) =>
    ids(filterAndSortKeys(keys, usageById, { ...DEFAULT_KEY_LIST, ...patch }));

  it('keeps the API order (oldest first) by default and reverses it for newest', () => {
    expect(run({})).toEqual(['k1', 'k2', 'k3', 'k4']);
    expect(run({ sort: 'newest' })).toEqual(['k4', 'k3', 'k2', 'k1']);
  });

  it('searches the name and the prefix, ignoring case', () => {
    expect(run({ q: 'ALPHA' })).toEqual(['k2']);
    expect(run({ q: 'helm_live_k3' })).toEqual(['k3']);
    expect(run({ q: 'nothing' })).toEqual([]);
  });

  it('filters by status', () => {
    expect(run({ status: 'active' })).toEqual(['k1', 'k3']);
    expect(run({ status: 'disabled' })).toEqual(['k2']);
    expect(run({ status: 'revoked' })).toEqual(['k4']);
  });

  it('sorts by today usage, highest first; keys without traffic go last in API order', () => {
    expect(run({ sort: 'requests' })).toEqual(['k2', 'k3', 'k1', 'k4']);
    expect(run({ sort: 'errors' })).toEqual(['k2', 'k3', 'k1', 'k4']);
  });

  it('sorts by cost, treating an unmeasured cost as zero', () => {
    expect(run({ sort: 'cost' })).toEqual(['k1', 'k2', 'k3', 'k4']);
  });

  it('sorts by name A to Z with unnamed keys last', () => {
    expect(run({ sort: 'name' })).toEqual(['k2', 'k4', 'k1', 'k3']);
  });

  it('does not mutate the input', () => {
    const copy = [...keys];
    run({ sort: 'newest' });
    expect(keys).toEqual(copy);
  });
});
