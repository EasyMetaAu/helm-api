import { describe, expect, it } from 'vitest';
import {
  buildCrumbs,
  describeError,
  defaultSidebarCollapsed,
  isNavActive,
  NAV_GROUPS,
  NAV_ITEMS,
  readSidebarPreference,
  resolveSidebarCollapsed,
  SIDEBAR_STORAGE_KEY,
  TAB_BAR_SEGS,
  writeSidebarPreference,
} from './shell';

const identity = (key: string) => key;

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const data = new Map(Object.entries(initial));
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, value),
  };
}

describe('admin navigation groups', () => {
  it('orders items by what the operator is doing, with the overview ungrouped', () => {
    expect(NAV_GROUPS.map((g) => [g.label, g.items.map((i) => i.label)])).toEqual([
      [null, ['Overview']],
      ['Connect', ['Providers', 'API Keys']],
      ['Routing', ['Lanes', 'Routing rules', 'Classification']],
      ['Operate', ['Requests', 'Memory']],
      ['System', ['Settings']],
    ]);
  });

  it('keeps every module reachable at its entry path', () => {
    expect(NAV_ITEMS.map((i) => i.seg)).toEqual([
      '',
      'providers',
      'keys',
      'lanes',
      'policies',
      'classifier',
      'requests',
      'memory',
      'settings',
    ]);
  });

  it('uses a plug icon for Providers, not the padlock', () => {
    const providers = NAV_ITEMS.find((i) => i.seg === 'providers');
    expect(providers?.icon).not.toContain('M16.5 10.5V6.75');
  });

  it('puts overview, requests, providers and keys on the phone tab bar', () => {
    expect(TAB_BAR_SEGS).toEqual(['', 'requests', 'providers', 'keys']);
    for (const seg of TAB_BAR_SEGS) expect(NAV_ITEMS.some((i) => i.seg === seg)).toBe(true);
  });
});

describe('isNavActive', () => {
  it('matches the module and its detail pages, and only the root for overview', () => {
    expect(isNavActive('/admin/', '/admin', '')).toBe(true);
    expect(isNavActive('/admin/requests', '/admin', '')).toBe(false);
    expect(isNavActive('/admin/requests/abc', '/admin', 'requests')).toBe(true);
    expect(isNavActive('/admin/keys', '/admin', 'requests')).toBe(false);
    expect(isNavActive('/requests', '', 'requests')).toBe(true);
  });
});

describe('sidebar collapse preference', () => {
  it('defaults to the icon rail below 1280px and the full sidebar from 1280px', () => {
    expect(defaultSidebarCollapsed(1024)).toBe(true);
    expect(defaultSidebarCollapsed(1279)).toBe(true);
    expect(defaultSidebarCollapsed(1280)).toBe(false);
    expect(defaultSidebarCollapsed(1440)).toBe(false);
  });

  it('lets the saved choice win over the width default', () => {
    expect(resolveSidebarCollapsed(false, 1100)).toBe(false);
    expect(resolveSidebarCollapsed(true, 1800)).toBe(true);
    expect(resolveSidebarCollapsed(null, 1100)).toBe(true);
    expect(resolveSidebarCollapsed(null, 1800)).toBe(false);
  });

  it('persists the choice and reads it back', () => {
    const storage = memoryStorage();
    expect(readSidebarPreference(storage)).toBeNull();
    writeSidebarPreference(storage, true);
    expect(storage.getItem(SIDEBAR_STORAGE_KEY)).toBe('collapsed');
    expect(readSidebarPreference(storage)).toBe(true);
    writeSidebarPreference(storage, false);
    expect(storage.getItem(SIDEBAR_STORAGE_KEY)).toBe('expanded');
    expect(readSidebarPreference(storage)).toBe(false);
  });

  it('ignores unknown stored values and survives unavailable storage', () => {
    expect(readSidebarPreference(memoryStorage({ [SIDEBAR_STORAGE_KEY]: 'huge' }))).toBeNull();
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    } as unknown as Storage;
    expect(readSidebarPreference(broken)).toBeNull();
    expect(() => writeSidebarPreference(broken, true)).not.toThrow();
  });
});

describe('buildCrumbs', () => {
  const base = '/admin';
  const ctx = { base, privacy: false, t: identity };

  it('shows no breadcrumb on list pages', () => {
    for (const routeId of ['/', '/requests', '/keys', '/providers', '/lanes', '/settings', null]) {
      expect(buildCrumbs({ ...ctx, routeId, data: {} })).toEqual([]);
    }
  });

  it('memory: a memory space page is "Memory › its name"; the list has no crumb', () => {
    expect(buildCrumbs({ ...ctx, routeId: '/memory', data: {}, memoryRecord: null })).toEqual([]);
    expect(buildCrumbs({ ...ctx, routeId: '/memory', data: {} })).toEqual([]);
    expect(
      buildCrumbs({ ...ctx, routeId: '/memory', data: {}, memoryRecord: 'agentcrew' }),
    ).toEqual([
      { label: 'Memory', href: '/admin/memory', testid: 'back-to-memory' },
      { label: 'agentcrew' },
    ]);
    // Another page never borrows the memory crumb.
    expect(buildCrumbs({ ...ctx, routeId: '/keys', data: {}, memoryRecord: 'agentcrew' })).toEqual(
      [],
    );
  });

  it('request detail: the parent crumb goes to the ?from= destination, with the back-link test id', () => {
    const from = '/admin/requests?status=error&page=2';
    const crumbs = buildCrumbs({
      ...ctx,
      routeId: '/requests/[traceId]',
      data: { backTo: from },
    });
    expect(crumbs).toEqual([
      { label: 'Requests', href: from, testid: 'back-to-requests' },
      { label: 'Request details' },
    ]);
  });

  it('request detail: falls back to the requests list when from is missing or unsafe', () => {
    for (const backTo of [undefined, '//evil.example/x', 'https://evil.example', '\\\\x']) {
      const crumbs = buildCrumbs({
        ...ctx,
        routeId: '/requests/[traceId]',
        data: { backTo },
      });
      expect(crumbs[0]).toMatchObject({ label: 'Requests', href: '/admin/requests' });
    }
  });

  it('request detail: names the real parent when the user came from a key page', () => {
    const crumbs = buildCrumbs({
      ...ctx,
      routeId: '/requests/[traceId]',
      data: { backTo: '/admin/keys/key_1?range=7d' },
    });
    expect(crumbs[0]).toMatchObject({ label: 'API Keys', href: '/admin/keys/key_1?range=7d' });
  });

  it('key detail: API Keys › key name, with a placeholder for unnamed keys', () => {
    expect(
      buildCrumbs({ ...ctx, routeId: '/keys/[keyId]', data: { key: { name: 'CI bot' } } }),
    ).toEqual([{ label: 'API Keys', href: '/admin/keys' }, { label: 'CI bot' }]);
    expect(
      buildCrumbs({ ...ctx, routeId: '/keys/[keyId]', data: { key: { name: '' } } })[1],
    ).toEqual({ label: 'Unnamed' });
  });

  it('provider detail: Providers › account, masked when privacy mode is on', () => {
    const data = { providerId: 'anthropic', account: 'me@example.com' };
    expect(buildCrumbs({ ...ctx, routeId: '/providers/[accountId]', data })).toEqual([
      { label: 'Providers', href: '/admin/providers' },
      { label: 'me@example.com' },
    ]);
    const masked = buildCrumbs({ ...ctx, privacy: true, routeId: '/providers/[accountId]', data });
    expect(masked[1]?.label).toMatch(/^#[0-9A-Z]{7}$/);
    expect(masked[1]?.label).not.toContain('example');
  });
});

describe('describeError', () => {
  const base = '/admin';

  it('names the missing thing in plain words for the detail pages', () => {
    expect(describeError({ status: 404, pathname: '/admin/providers/anthropic~x', base })).toEqual({
      title: 'Page not found',
      message:
        'We could not find this account. It may have been removed, or the link may be wrong.',
      module: { label: 'Providers', href: '/admin/providers' },
    });
    expect(describeError({ status: 404, pathname: '/admin/keys/k1', base }).message).toBe(
      'We could not find this API key. It may have been deleted, or the link may be wrong.',
    );
    expect(describeError({ status: 404, pathname: '/admin/requests/t1', base }).message).toBe(
      'We could not find this request. It may have expired, or the link may be wrong.',
    );
  });

  it('uses a generic not-found message elsewhere and sends the user to the module entry', () => {
    const e = describeError({ status: 404, pathname: '/admin/lanes/nope', base });
    expect(e.message).toBe('We could not find this page. The link may be wrong.');
    expect(e.module).toEqual({ label: 'Lanes', href: '/admin/lanes' });
  });

  it('has no module for an unknown or root path (the overview is the only way out)', () => {
    expect(describeError({ status: 404, pathname: '/admin/whatever', base }).module).toBeNull();
    expect(describeError({ status: 404, pathname: '/admin/', base }).module).toBeNull();
  });

  it('explains other failures without technical wording', () => {
    const e = describeError({ status: 500, pathname: '/admin/requests', base });
    expect(e.title).toBe('Something went wrong');
    expect(e.message).toBe(
      'This page could not be loaded. Try again in a moment, or go back to the overview.',
    );
    expect(e.module).toEqual({ label: 'Requests', href: '/admin/requests' });
  });
});
