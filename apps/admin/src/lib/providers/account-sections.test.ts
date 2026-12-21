import { describe, expect, it } from 'vitest';
import { accountSectionIds, accountSectionSearch, resolveAccountSection } from './account-sections';

const params = (search: string) => new URLSearchParams(search);

describe('account page sections', () => {
  it('offers four sections for an account Helm manages, and only overview + usage otherwise', () => {
    expect(accountSectionIds(true)).toEqual(['overview', 'usage', 'models', 'settings']);
    // A remote (upstream) account is read-only: nothing to configure here.
    expect(accountSectionIds(false)).toEqual(['overview', 'usage']);
  });

  it('follows ?section= and falls back to the overview for a missing, unknown or hidden section', () => {
    const all = accountSectionIds(true);
    expect(resolveAccountSection(params('section=usage'), all)).toBe('usage');
    expect(resolveAccountSection(params('section=settings'), all)).toBe('settings');
    expect(resolveAccountSection(params(''), all)).toBe('overview');
    expect(resolveAccountSection(params('section=nope'), all)).toBe('overview');
    expect(resolveAccountSection(params('section=settings'), accountSectionIds(false))).toBe(
      'overview',
    );
  });

  it('maps an old ?tab= link onto the section of the same name, and ?section= wins over it', () => {
    const all = accountSectionIds(true);
    expect(resolveAccountSection(params('tab=models'), all)).toBe('models');
    expect(resolveAccountSection(params('source=upstream&tab=usage'), all)).toBe('usage');
    expect(resolveAccountSection(params('tab=models&section=usage'), all)).toBe('usage');
    expect(resolveAccountSection(params('tab=bogus'), all)).toBe('overview');
  });

  it('writes the section into the query string, drops the old tab and keeps other parameters', () => {
    expect(accountSectionSearch('', 'usage')).toBe('?section=usage');
    expect(accountSectionSearch('?source=upstream', 'usage')).toBe(
      '?source=upstream&section=usage',
    );
    expect(accountSectionSearch('?tab=models&x=1', 'settings')).toBe('?x=1&section=settings');
  });
});
