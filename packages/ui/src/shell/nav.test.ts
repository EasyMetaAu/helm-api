import { describe, expect, it } from 'vitest';
import {
  defaultSidebarCollapsed,
  hrefForSeg,
  isNavActive,
  readSidebarPreference,
  resolveSidebarCollapsed,
  writeSidebarPreference,
} from './nav';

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

describe('shell nav matching', () => {
  it('builds the entry href of a module under a base path', () => {
    expect(hrefForSeg('/portal', '')).toBe('/portal/');
    expect(hrefForSeg('/portal', 'requests')).toBe('/portal/requests');
    expect(hrefForSeg('', 'keys')).toBe('/keys');
  });

  it('marks a module active on its entry page and everything below it', () => {
    expect(isNavActive('/portal/requests', '/portal', 'requests')).toBe(true);
    expect(isNavActive('/portal/requests/abc', '/portal', 'requests')).toBe(true);
    expect(isNavActive('/portal/requests-x', '/portal', 'requests')).toBe(false);
    expect(isNavActive('/portal/account', '/portal', 'requests')).toBe(false);
  });

  it('marks the overview active only at the root', () => {
    expect(isNavActive('/portal/', '/portal', '')).toBe(true);
    expect(isNavActive('/portal', '/portal', '')).toBe(true);
    expect(isNavActive('/portal/requests', '/portal', '')).toBe(false);
    expect(isNavActive('/', '', '')).toBe(true);
  });
});

describe('sidebar preference', () => {
  it('defaults to the icon rail below 1280px and expanded from 1280px', () => {
    expect(defaultSidebarCollapsed(1279)).toBe(true);
    expect(defaultSidebarCollapsed(1280)).toBe(false);
  });

  it('lets a saved choice win over the width default', () => {
    expect(resolveSidebarCollapsed(false, 1000)).toBe(false);
    expect(resolveSidebarCollapsed(true, 2000)).toBe(true);
    expect(resolveSidebarCollapsed(null, 1000)).toBe(true);
  });

  it('round-trips the choice under an app-specific storage key', () => {
    const storage = memoryStorage();
    expect(readSidebarPreference(storage, 'helm_portal_sidebar')).toBeNull();
    writeSidebarPreference(storage, true, 'helm_portal_sidebar');
    expect(storage.getItem('helm_portal_sidebar')).toBe('collapsed');
    expect(readSidebarPreference(storage, 'helm_portal_sidebar')).toBe(true);
    writeSidebarPreference(storage, false, 'helm_portal_sidebar');
    expect(readSidebarPreference(storage, 'helm_portal_sidebar')).toBe(false);
    expect(readSidebarPreference(storage, 'helm_admin_sidebar')).toBeNull();
  });

  it('survives blocked storage', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(readSidebarPreference(blocked)).toBeNull();
    expect(() => writeSidebarPreference(blocked, true)).not.toThrow();
  });
});
