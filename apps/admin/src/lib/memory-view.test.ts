import { describe, expect, it } from 'vitest';
import type { MemoryStats } from '$lib/api/memory.js';
import {
  memorySearch,
  memoryStatusSummary,
  parseMemoryQuery,
  type MemoryQuery,
} from './memory-view.js';

const scope = { accountId: 'acct', projectId: 'proj-a', resourceId: null, threadId: null };

describe('parseMemoryQuery', () => {
  it('opens By Scope with nothing selected when the URL carries no state', () => {
    expect(parseMemoryQuery(new URLSearchParams(''))).toEqual({
      view: 'scope',
      scope: null,
      key: null,
    });
  });

  it('reads the key view and its selected key', () => {
    expect(parseMemoryQuery(new URLSearchParams('view=key&key=k1'))).toEqual({
      view: 'key',
      scope: null,
      key: 'k1',
    });
  });

  it('treats the old /memory?key=<id> deep link as the key view', () => {
    expect(parseMemoryQuery(new URLSearchParams('key=k1')).view).toBe('key');
  });

  it('reads a selected scope and maps empty levels to null', () => {
    expect(parseMemoryQuery(new URLSearchParams('scope=acct%7Cproj-a%7C%7C'))).toEqual({
      view: 'scope',
      scope,
      key: null,
    });
  });

  it('ignores a malformed scope (no account) and an unknown view', () => {
    expect(parseMemoryQuery(new URLSearchParams('view=nope&scope=%7Cproj-a%7C%7C'))).toEqual({
      view: 'scope',
      scope: null,
      key: null,
    });
  });
});

describe('memorySearch', () => {
  it('is empty for the default view with nothing selected', () => {
    expect(memorySearch({ view: 'scope', scope: null, key: null })).toBe('');
  });

  it('round-trips a scope with ids that contain separators', () => {
    const query: MemoryQuery = {
      view: 'scope',
      scope: { accountId: 'a|b', projectId: 'p c', resourceId: 'r/1', threadId: null },
      key: null,
    };
    expect(parseMemoryQuery(new URLSearchParams(memorySearch(query)))).toEqual(query);
  });

  it('writes the key view with its key and drops a scope that belongs to the other view', () => {
    const search = memorySearch({ view: 'key', scope, key: 'k1' });
    expect(search).toBe('view=key&key=k1');
  });

  it('writes the key view without a key when none is chosen yet', () => {
    expect(memorySearch({ view: 'key', scope: null, key: null })).toBe('view=key');
  });
});

function stats(overrides: Partial<MemoryStats['queue']> = {}): MemoryStats {
  return {
    generatedAt: '2026-07-04T03:40:00.000Z',
    scope: {},
    storage: {
      threads: 1,
      messages: 1,
      observations: 1,
      facts: 0,
      activeFacts: 0,
      reflections: 0,
      activeReflections: 0,
    },
    queue: {
      pending: 0,
      running: 0,
      done: 0,
      failed: 0,
      open: 0,
      staleRunning: 0,
      oldestPendingAt: null,
      oldestRunningAt: null,
      newestDoneAt: '2026-07-04T03:39:20.000Z',
      newestFailedAt: null,
      byType: [],
      ...overrides,
    },
    activity: {
      lastMessageAt: '2026-07-04T03:20:00.000Z',
      lastObservationAt: '2026-07-04T03:38:00.000Z',
      lastFactUpdatedAt: null,
      lastReflectionUpdatedAt: null,
    },
  } as MemoryStats;
}

describe('memoryStatusSummary', () => {
  it('is unknown before stats arrive', () => {
    expect(memoryStatusSummary(null)).toEqual({
      health: 'unknown',
      queueOpen: null,
      lagMs: null,
      lastActivityAt: null,
    });
  });

  it('reports the open queue, the wait of the oldest pending job and the newest activity', () => {
    const summary = memoryStatusSummary(
      stats({ open: 5, pending: 5, oldestPendingAt: '2026-07-04T03:34:25.000Z' }),
    );
    expect(summary.queueOpen).toBe(5);
    expect(summary.lagMs).toBe(Date.parse('2026-07-04T03:40:00.000Z') - Date.parse('2026-07-04T03:34:25.000Z'));
    expect(summary.lastActivityAt).toBe('2026-07-04T03:39:20.000Z');
  });

  it('is healthy while idle or running, and warns on stale jobs (the same rule as the status badge)', () => {
    expect(memoryStatusSummary(stats()).health).toBe('ok');
    expect(memoryStatusSummary(stats({ running: 2, open: 2 })).health).toBe('ok');
    expect(memoryStatusSummary(stats({ staleRunning: 1 })).health).toBe('warn');
  });
});
