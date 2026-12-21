import { describe, expect, it } from 'vitest';
import type { MemoryStats } from '$lib/api/memory.js';
import {
  memorySearch,
  memoryStatusSummary,
  parseMemoryQuery,
  parseScopeId,
  pickerMode,
  scopeId,
  scopeParts,
  scopePath,
  type MemoryQuery,
} from './memory-view.js';

const scope = { accountId: 'acct', projectId: 'proj-a', resourceId: null, threadId: null };

const NO_FILTER = { search: '', status: 'active' } as const;

describe('parseMemoryQuery', () => {
  it('opens the list on the Scope tab when the URL carries no state', () => {
    expect(parseMemoryQuery(new URLSearchParams(''))).toEqual({
      tab: 'scope',
      scope: null,
      key: null,
      ...NO_FILTER,
    });
  });

  it('reads the Key tab of the list (?tab=key)', () => {
    expect(parseMemoryQuery(new URLSearchParams('tab=key'))).toEqual({
      tab: 'key',
      scope: null,
      key: null,
      ...NO_FILTER,
    });
  });

  it('still reads the old ?view=key link as the Key tab', () => {
    expect(parseMemoryQuery(new URLSearchParams('view=key')).tab).toBe('key');
  });

  it('reads a key record (?key=<id>), the link a key detail page has always used', () => {
    expect(parseMemoryQuery(new URLSearchParams('key=k1'))).toEqual({
      tab: 'key',
      scope: null,
      key: 'k1',
      ...NO_FILTER,
    });
    // The old two-part form opens the same record.
    expect(parseMemoryQuery(new URLSearchParams('view=key&key=k1')).key).toBe('k1');
  });

  it('reads a scope record and maps empty levels to null', () => {
    expect(parseMemoryQuery(new URLSearchParams('scope=acct%7Cproj-a%7C%7C'))).toEqual({
      tab: 'scope',
      scope,
      key: null,
      ...NO_FILTER,
    });
  });

  it('reads the search text and the status filter of a record', () => {
    const query = parseMemoryQuery(
      new URLSearchParams('scope=acct%7Cproj-a%7C%7C&q=blue%20cat&status=archived'),
    );
    expect(query.search).toBe('blue cat');
    expect(query.status).toBe('archived');
  });

  it('falls back to Active for an unknown status and trims the search', () => {
    const query = parseMemoryQuery(
      new URLSearchParams('scope=acct%7Cp%7C%7C&q=%20x%20&status=nope'),
    );
    expect(query.status).toBe('active');
    expect(query.search).toBe('x');
  });

  it('ignores a malformed scope (no account) and an unknown tab', () => {
    expect(parseMemoryQuery(new URLSearchParams('tab=nope&scope=%7Cproj-a%7C%7C'))).toEqual({
      tab: 'scope',
      scope: null,
      key: null,
      ...NO_FILTER,
    });
  });
});

describe('memorySearch', () => {
  const list = (over: Partial<MemoryQuery> = {}): MemoryQuery => ({
    tab: 'scope',
    scope: null,
    key: null,
    ...NO_FILTER,
    ...over,
  });

  it('is empty for the list on the Scope tab', () => {
    expect(memorySearch(list())).toBe('');
  });

  it('writes the Key tab as ?tab=key', () => {
    expect(memorySearch(list({ tab: 'key' }))).toBe('tab=key');
  });

  it('writes a scope record and a key record, one level only', () => {
    expect(memorySearch(list({ scope }))).toBe('scope=acct%7Cproj-a%7C%7C');
    expect(memorySearch(list({ tab: 'key', key: 'k1' }))).toBe('key=k1');
    // A key wins over a scope that belongs to the other tab; the tab is implied by the record.
    expect(memorySearch(list({ tab: 'key', scope, key: 'k1' }))).toBe('key=k1');
  });

  it('writes the filters only for a record, and the default status not at all', () => {
    expect(memorySearch(list({ scope, search: 'blue', status: 'archived' }))).toBe(
      'scope=acct%7Cproj-a%7C%7C&q=blue&status=archived',
    );
    expect(memorySearch(list({ scope, search: '  ' }))).toBe('scope=acct%7Cproj-a%7C%7C');
    expect(memorySearch(list({ search: 'blue', status: 'all' }))).toBe('');
  });

  it('round-trips every level through parse -> search -> parse', () => {
    const queries: MemoryQuery[] = [
      list(),
      list({ tab: 'key' }),
      list({ tab: 'key', key: 'k 1/x' }),
      list({
        scope: { accountId: 'a|b', projectId: 'p c', resourceId: 'r/1', threadId: null },
        search: 'blue & green',
        status: 'superseded',
      }),
    ];
    for (const query of queries) {
      const back = parseMemoryQuery(new URLSearchParams(memorySearch(query)));
      expect(back).toEqual(query);
    }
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
    expect(summary.lagMs).toBe(
      Date.parse('2026-07-04T03:40:00.000Z') - Date.parse('2026-07-04T03:34:25.000Z'),
    );
    expect(summary.lastActivityAt).toBe('2026-07-04T03:39:20.000Z');
  });

  it('is healthy while idle or running, and warns on stale jobs (the same rule as the status badge)', () => {
    expect(memoryStatusSummary(stats()).health).toBe('ok');
    expect(memoryStatusSummary(stats({ running: 2, open: 2 })).health).toBe('ok');
    expect(memoryStatusSummary(stats({ staleRunning: 1 })).health).toBe('warn');
  });
});

describe('scopeParts / scopePath', () => {
  it('lists only the levels a scope has, in project / resource / thread order', () => {
    expect(scopeParts({ accountId: 'a', projectId: 'p', resourceId: null, threadId: 't' })).toEqual(
      [
        { kind: 'project', value: 'p' },
        { kind: 'thread', value: 't' },
      ],
    );
    expect(
      scopeParts({ accountId: 'a', projectId: null, resourceId: null, threadId: null }),
    ).toEqual([]);
  });

  it('joins the present levels without placeholder dashes', () => {
    expect(scopePath({ accountId: 'a', projectId: 'ww', resourceId: 'repo', threadId: 'th' })).toBe(
      'ww · repo · th',
    );
    const onlyProject = scopePath({
      accountId: 'a',
      projectId: 'agentcrew',
      resourceId: null,
      threadId: null,
    });
    expect(onlyProject).toBe('agentcrew');
    expect(onlyProject).not.toContain('—');
  });

  it('is empty for an account-wide scope (the caller shows "Whole account")', () => {
    expect(scopePath({ accountId: 'a', projectId: null, resourceId: null, threadId: null })).toBe(
      '',
    );
  });
});

describe('scopeId', () => {
  it('round-trips a scope through one string (the picker option value)', () => {
    const s = { accountId: 'a|b', projectId: 'p c', resourceId: null, threadId: 't' };
    expect(parseScopeId(scopeId(s))).toEqual(s);
  });

  it('gives different scopes different ids and rejects a malformed id', () => {
    expect(scopeId(scope)).not.toBe(scopeId({ ...scope, projectId: 'proj-b' }));
    expect(parseScopeId('nope')).toBeNull();
  });
});

describe('pickerMode', () => {
  it('shows a few items as pills and many as a searchable select', () => {
    expect(pickerMode(1)).toBe('pills');
    expect(pickerMode(6)).toBe('pills');
    expect(pickerMode(7)).toBe('select');
    expect(pickerMode(200)).toBe('select');
  });
});
