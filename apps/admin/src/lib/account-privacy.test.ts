import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountPrivacy, privacyStorageFailed, setAccountPrivacy } from './account-privacy';

// jsdom's localStorage is non-functional under the opaque origin this suite runs in, so
// install a real in-memory Storage whose writes can be made to fail.
let map: Map<string, string>;
let denyWrites: boolean;

describe('account privacy mode', () => {
  beforeEach(() => {
    map = new Map();
    denyWrites = false;
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (map.has(k) ? (map.get(k) as string) : null),
      setItem: (k: string, v: string) => {
        if (denyWrites) throw new Error('denied');
        map.set(k, String(v));
      },
      removeItem: (k: string) => void map.delete(k),
      clear: () => map.clear(),
      key: (i: number) => [...map.keys()][i] ?? null,
      get length() {
        return map.size;
      },
    } as Storage);
    setAccountPrivacy(false);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('writes the preference to storage and publishes it to subscribers', () => {
    expect(setAccountPrivacy(true)).toBe(true);
    expect(get(accountPrivacy)).toBe(true);
    expect(map.get('helm_admin_account_privacy')).toBe('on');
    expect(setAccountPrivacy(false)).toBe(true);
    expect(get(accountPrivacy)).toBe(false);
    expect(map.get('helm_admin_account_privacy')).toBe('off');
  });

  it('fails closed (stays on) and reports it when storage cannot be written', () => {
    denyWrites = true;
    expect(setAccountPrivacy(false)).toBe(false);
    expect(get(accountPrivacy)).toBe(true);
    expect(get(privacyStorageFailed)).toBe(true);
  });

  it('clears the storage-failure flag once a write succeeds again', () => {
    denyWrites = true;
    setAccountPrivacy(true);
    expect(get(privacyStorageFailed)).toBe(true);
    denyWrites = false;
    expect(setAccountPrivacy(true)).toBe(true);
    expect(get(privacyStorageFailed)).toBe(false);
  });
});
