import { describe, expect, it, vi } from 'vitest';
import { findNeighbors, neighborHref, parseFromTarget } from './neighbors.js';

describe('parseFromTarget', () => {
  const opts = { base: '/admin', keys: true };

  it('reads a requests list URL and keeps every filter', () => {
    const target = parseFromTarget('/admin/requests?status=error&range=7d&page=3', opts);
    expect(target?.kind).toBe('requests');
    expect(target?.search.get('status')).toBe('error');
    expect(target?.search.get('range')).toBe('7d');
    expect(target?.search.get('page')).toBe('3');
  });

  it('accepts the bare list and a key detail page', () => {
    expect(parseFromTarget('/admin/requests', opts)).toMatchObject({ kind: 'requests' });
    const key = parseFromTarget('/admin/keys/key_1?range=7d', opts);
    expect(key).toMatchObject({ kind: 'key', keyId: 'key_1' });
    expect(key?.search.get('range')).toBe('7d');
  });

  it('works without a base path (portal)', () => {
    expect(parseFromTarget('/requests?model=gpt', { base: '' })).toMatchObject({
      kind: 'requests',
    });
  });

  it('refuses other pages, detail pages, foreign origins and the keys list', () => {
    for (const from of [
      null,
      '',
      '/admin/providers',
      '/admin/requests/req_1',
      '/admin/requestsx',
      '/requests?x=1',
      'https://evil.example/admin/requests',
      '//evil.example/admin/requests',
      '/admin/keys',
      '/admin/keys/a/b',
    ]) {
      expect(parseFromTarget(from, opts), String(from)).toBeNull();
    }
    expect(parseFromTarget('/requests', { base: '', keys: false })).toMatchObject({
      kind: 'requests',
    });
    expect(parseFromTarget('/keys/k1', { base: '', keys: false })).toBeNull();
  });
});

describe('findNeighbors', () => {
  const page = (ids: string[], p: number, pageSize: number, total: number) => ({
    items: ids.map((request_id) => ({ request_id })),
    page: p,
    pageSize,
    total,
  });

  it('returns the rows above and below inside one page', async () => {
    const fetchPage = vi.fn(async () => page(['a', 'b', 'c'], 1, 3, 3));
    expect(await findNeighbors('b', { startPage: 1, maxPages: 1, fetchPage })).toEqual({
      prev: 'a',
      next: 'c',
    });
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it('has no previous at the very first row and no next at the very last row', async () => {
    const one = async () => page(['a', 'b'], 1, 2, 2);
    expect(await findNeighbors('a', { startPage: 1, maxPages: 1, fetchPage: one })).toEqual({
      prev: null,
      next: 'b',
    });
    expect(await findNeighbors('b', { startPage: 1, maxPages: 1, fetchPage: one })).toEqual({
      prev: 'a',
      next: null,
    });
  });

  it('crosses a page boundary in both directions', async () => {
    const pages: Record<number, ReturnType<typeof page>> = {
      1: page(['a', 'b'], 1, 2, 6),
      2: page(['c', 'd'], 2, 2, 6),
      3: page(['e', 'f'], 3, 2, 6),
    };
    const fetchPage = vi.fn(async (p: number) => pages[p]);
    expect(await findNeighbors('c', { startPage: 2, maxPages: 1, fetchPage })).toEqual({
      prev: 'b',
      next: 'd',
    });
    expect(await findNeighbors('d', { startPage: 2, maxPages: 1, fetchPage })).toEqual({
      prev: 'c',
      next: 'e',
    });
    expect(fetchPage).toHaveBeenCalledWith(1);
    expect(fetchPage).toHaveBeenCalledWith(3);
  });

  it('scans later pages (an infinite-scrolled list) and gives up after maxPages', async () => {
    const pages: Record<number, ReturnType<typeof page>> = {
      1: page(['a', 'b'], 1, 2, 8),
      2: page(['c', 'd'], 2, 2, 8),
      3: page(['e', 'f'], 3, 2, 8),
      4: page(['g', 'h'], 4, 2, 8),
    };
    const fetchPage = async (p: number) => pages[p];
    expect(await findNeighbors('e', { startPage: 1, maxPages: 4, fetchPage })).toEqual({
      prev: 'd',
      next: 'f',
    });
    expect(await findNeighbors('g', { startPage: 1, maxPages: 2, fetchPage })).toBeNull();
  });

  it('is not determinable when the request is not in the list or the list cannot be read', async () => {
    expect(
      await findNeighbors('zzz', {
        startPage: 1,
        maxPages: 1,
        fetchPage: async () => page(['a'], 1, 1, 1),
      }),
    ).toBeNull();
    expect(
      await findNeighbors('a', {
        startPage: 1,
        maxPages: 1,
        fetchPage: async () => {
          throw new Error('boom');
        },
      }),
    ).toBeNull();
  });

  it('survives a failing neighbor page by leaving only that side empty', async () => {
    const fetchPage = async (p: number) => {
      if (p === 1) throw new Error('boom');
      return page(['c', 'd'], 2, 2, 4);
    };
    expect(await findNeighbors('c', { startPage: 2, maxPages: 1, fetchPage })).toEqual({
      prev: null,
      next: 'd',
    });
  });
});

describe('neighborHref', () => {
  it('carries the originating list and the open tab to the neighbor', () => {
    expect(
      neighborHref({
        base: '/admin',
        requestId: 'req 2',
        from: '/admin/requests?status=error&page=2',
        tab: 'response',
      }),
    ).toBe(
      '/admin/requests/req%202?from=%2Fadmin%2Frequests%3Fstatus%3Derror%26page%3D2&tab=response',
    );
    expect(neighborHref({ base: '', requestId: 'r', from: '/requests' })).toBe(
      '/requests/r?from=%2Frequests',
    );
  });
});
