import { describe, expect, it } from 'vitest';
import type { MemoryStats } from '$lib/api/memory.js';
import { memoryOpsGroups, type OpsDeps } from './memory-ops.js';

const deps: OpsDeps = {
  tr: (key, vars) =>
    key.replace(/\{(\w+)\}/g, (_, name: string) => String(vars?.[name] ?? `{${name}}`)),
  formatNumber: (n) => n.toLocaleString('en-US'),
  formatTime: (iso) => `at ${iso.slice(0, 10)}`,
  reasonText: (reason) => ({ disabled: 'Memory is not turned on for this key' })[reason] ?? reason,
  jobWord: (type, status) => `${type}/${status}`,
};

function stats(over: Partial<MemoryStats> = {}): MemoryStats {
  return {
    generatedAt: '2026-12-22T10:00:00.000Z',
    scope: {},
    storage: {
      threads: 691,
      messages: 1200,
      observations: 400,
      facts: 34662,
      activeFacts: 10354,
      reflections: 6464,
      activeReflections: 1,
    },
    queue: {
      pending: 0,
      running: 0,
      done: 9,
      failed: 0,
      open: 0,
      staleRunning: 0,
      oldestPendingAt: null,
      oldestRunningAt: null,
      newestDoneAt: '2026-12-22T09:00:00.000Z',
      newestFailedAt: null,
      byType: [],
    },
    activity: {
      lastMessageAt: '2026-12-22T09:30:00.000Z',
      lastObservationAt: null,
      lastFactUpdatedAt: null,
      lastReflectionUpdatedAt: null,
    },
    ...over,
  } as MemoryStats;
}

const group = (groups: ReturnType<typeof memoryOpsGroups>, id: string) =>
  groups.find((g) => g.id === id);
const flat = (rows: Array<{ label: string; value?: string | null }>) =>
  Object.fromEntries(rows.map((row) => [row.label, row.value]));

const sample = {
  hydratedRequestUsd: 0.012345,
  requests: 100,
  opportunities: 40,
  hydrated: 12,
  queued: 0,
  stored: 90,
  failed: 0,
  tokens: 1234,
  reasons: { disabled: 100, brand_new: 2 },
};

describe('memoryOpsGroups', () => {
  it('makes four titled groups in a fixed order', () => {
    const groups = memoryOpsGroups(
      stats({
        coverage: { withSource: 5, withoutSource: 1, disabled: 0, pending: 0 },
        sample,
      }),
      deps,
    );
    expect(groups.map((g) => g.id)).toEqual(['facts', 'requests', 'jobs', 'times']);
    // The counts come from every fact ever stored (replaced, archived and deleted ones too),
    // not from the "Remembered" total above, so the title says so.
    expect(groups.map((g) => g.title)).toEqual([
      'All facts, including replaced and deleted ones',
      'Last 100 requests',
      'Background jobs',
      'Times',
    ]);
  });

  it('leaves out fact rows that are zero and mean nothing is wrong, but always says how many have a source', () => {
    const groups = memoryOpsGroups(
      stats({ coverage: { withSource: 0, withoutSource: 0, disabled: 0, pending: 0 } }),
      deps,
    );
    expect(flat(group(groups, 'facts')?.rows ?? [])).toEqual({ 'Facts with a source': '0 facts' });
  });

  it('shows the fact rows that carry a number, each with its unit', () => {
    const groups = memoryOpsGroups(
      stats({ coverage: { withSource: 0, withoutSource: 34662, disabled: 2, pending: 5 } }),
      deps,
    );
    expect(flat(group(groups, 'facts')?.rows ?? [])).toEqual({
      'Facts with a source': '0 facts',
      'Facts without a source': '34,662 facts',
      'Facts waiting for a check': '5 facts',
      'Facts on turned-off topics': '2 facts',
    });
  });

  it('says what the recent requests did, then why memory was not used, with no slash pairs', () => {
    const groups = memoryOpsGroups(stats({ sample }), deps);
    const rows = group(groups, 'requests')?.rows ?? [];
    const values = flat(rows);
    expect(values['Could use memory']).toBe('40 times');
    expect(values['Actually used memory']).toBe('12 times');
    expect(values['Extra input tokens']).toBe('1,234 tokens');
    expect(values['Memory is not turned on for this key']).toBe('100 times');
    expect(values.brand_new).toBe('2 times');
    expect(values['Known cost of requests that used memory']).toBe('$0.012345');
    // The three summary rows come before the reasons.
    expect(rows.slice(0, 3).map((r) => r.label)).toEqual([
      'Could use memory',
      'Actually used memory',
      'Extra input tokens',
    ]);
    for (const row of rows) expect(`${row.label} ${row.value ?? ''}`).not.toMatch(/ \/ /);
  });

  it('leaves out recorded, waiting and failed conversation text while they are zero', () => {
    const quiet = memoryOpsGroups(stats({ sample: { ...sample, queued: 0, failed: 0 } }), deps);
    const labels = (group(quiet, 'requests')?.rows ?? []).map((r) => r.label);
    expect(labels).not.toContain('Conversation text recorded');
    expect(labels).not.toContain('Conversation text waiting');
    expect(labels).not.toContain('Conversation text failed');
    const noisy = memoryOpsGroups(stats({ sample: { ...sample, queued: 3, failed: 1 } }), deps);
    const values = flat(group(noisy, 'requests')?.rows ?? []);
    expect(values['Conversation text waiting']).toBe('3 times');
    expect(values['Conversation text failed']).toBe('1 times');
  });

  it('shows the cost only when the gateway knows it and it is above zero', () => {
    for (const usd of [null, 0]) {
      const groups = memoryOpsGroups(
        stats({ sample: { ...sample, hydratedRequestUsd: usd } }),
        deps,
      );
      expect(flat(group(groups, 'requests')?.rows ?? [])['Known cost of requests that used memory']).toBeUndefined();
    }
  });

  it('marks the recent-request sample as unavailable when the gateway could not read it', () => {
    const groups = memoryOpsGroups(stats({ sampleUnavailable: true }), deps);
    expect(flat(group(groups, 'requests')?.rows ?? [])['Memory use']).toBe('Unavailable');
  });

  it('says in one line that no job is waiting or stuck instead of listing zeros', () => {
    const jobs = group(memoryOpsGroups(stats(), deps), 'jobs');
    expect(jobs?.rows).toEqual([]);
    expect(jobs?.note).toBe('No waiting or stuck jobs');
  });

  it('lists only the job types that wait, run, fail or are stuck, with the longest wait', () => {
    const jobs = group(
      memoryOpsGroups(
        stats({
          queue: {
            ...stats().queue,
            pending: 4,
            running: 2,
            staleRunning: 1,
            open: 6,
            oldestPendingAt: '2026-12-22T08:00:00.000Z',
            byType: [
              { type: 'observer', status: 'pending', count: 4 },
              { type: 'observer', status: 'running', count: 2 },
              { type: 'observer', status: 'done', count: 90 },
              { type: 'reflector', status: 'failed', count: 0 },
            ],
          },
        }),
        deps,
      ),
      'jobs',
    );
    expect(jobs?.note).toBeUndefined();
    expect(jobs?.rows).toEqual([
      { label: 'observer/pending', value: '4 items', testid: 'memory-job-row' },
      { label: 'observer/running', value: '2 items', testid: 'memory-job-row' },
      { label: 'Jobs stuck', value: '1 items' },
      { label: 'Longest wait', value: '2h' },
    ]);
  });

  it('gives each time its own row and leaves out the ones it does not have', () => {
    const times = group(memoryOpsGroups(stats(), deps), 'times');
    expect(flat(times?.rows ?? [])).toEqual({
      'Last message': 'at 2026-12-22',
      'Last finished job': 'at 2026-12-22',
    });
  });
});
