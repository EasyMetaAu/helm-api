import { describe, expect, it } from 'vitest';
import { accountTabIds, accountTabSearch, resolveAccountTab } from './account-tabs';

describe('account home tabs', () => {
  it('offers all four tabs for an account Helm manages, and only overview + usage otherwise', () => {
    expect(accountTabIds(true)).toEqual(['overview', 'usage', 'models', 'settings']);
    // A remote (upstream) account is read-only: nothing to configure here.
    expect(accountTabIds(false)).toEqual(['overview', 'usage']);
  });

  it('follows ?tab= and falls back to the overview for a missing, unknown or hidden tab', () => {
    const all = accountTabIds(true);
    expect(resolveAccountTab('usage', all)).toBe('usage');
    expect(resolveAccountTab('settings', all)).toBe('settings');
    expect(resolveAccountTab(null, all)).toBe('overview');
    expect(resolveAccountTab('nope', all)).toBe('overview');
    expect(resolveAccountTab('settings', accountTabIds(false))).toBe('overview');
  });

  it('writes the tab into the query string without losing other parameters', () => {
    expect(accountTabSearch('', 'usage')).toBe('?tab=usage');
    expect(accountTabSearch('?source=upstream', 'usage')).toBe('?source=upstream&tab=usage');
    expect(accountTabSearch('?tab=models&x=1', 'settings')).toBe('?tab=settings&x=1');
  });
});
