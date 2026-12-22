import { describe, expect, it } from 'vitest';
import type { MemoryStats } from '$lib/api/memory.js';
import { memoryOpsRows, type OpsDeps } from './memory-ops.js';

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

const flat = (rows: Array<{ label: string; value?: string | null }>) =>
  Object.fromEntries(rows.map((row) => [row.label, row.value]));

describe('memoryOpsRows', () => {
  it('splits "with / without a source" into two rows, each with a unit', () => {
    const { facts } = memoryOpsRows(
      stats({
        coverage: { withSource: 0, withoutSource: 34662, disabled: 2, pending: 5 },
      }),
      deps,
    );
    const rows = flat(facts);
    expect(rows['Facts with a source']).toBe('0 facts');
    expect(rows['Facts without a source']).toBe('34,662 facts');
    expect(rows['Facts waiting for a check']).toBe('5 facts');
    expect(rows['Facts on turned-off topics']).toBe('2 facts');
  });

  it('says what the recent requests did in one sentence, and no slash pairs anywhere', () => {
    const { facts, reasons } = memoryOpsRows(
      stats({
        sample: {
          hydratedRequestUsd: 0.012345,
          requests: 100,
          opportunities: 40,
          hydrated: 12,
          queued: 3,
          stored: 90,
          failed: 1,
          tokens: 1234,
          reasons: { disabled: 100, brand_new: 2 },
        },
      }),
      deps,
    );
    const rows = flat(facts);
    expect(rows['Last 100 requests']).toBe('Could use memory 40 times, did 12 times');
    expect(rows['Conversation text recorded']).toBe('90 times');
    expect(rows['Conversation text waiting']).toBe('3 times');
    expect(rows['Conversation text failed']).toBe('1 times');
    expect(rows['Known cost of requests that used memory']).toBe('$0.012345');
    expect(rows['Extra input tokens']).toBe('1,234 tokens');
    expect(flat(reasons)).toEqual({
      'Memory is not turned on for this key': '100 times',
      brand_new: '2 times',
    });
    for (const row of [...facts, ...reasons]) {
      expect(`${row.label} ${row.value ?? ''}`).not.toMatch(/ \/ /);
    }
  });

  it('shows the cost only when the gateway knows it', () => {
    const { facts } = memoryOpsRows(
      stats({
        sample: {
          hydratedRequestUsd: null,
          requests: 1,
          opportunities: 0,
          hydrated: 0,
          queued: 0,
          stored: 0,
          failed: 0,
          tokens: 0,
          reasons: {},
        },
      }),
      deps,
    );
    expect(flat(facts)['Known cost of requests that used memory']).toBeUndefined();
  });

  it('marks the recent-request sample as unavailable when the gateway could not read it', () => {
    const { facts } = memoryOpsRows(stats({ sampleUnavailable: true }), deps);
    expect(flat(facts)['Recent requests']).toBe('Unavailable');
  });

  it('puts the waiting, running and stuck jobs on separate rows with the longest wait as a time', () => {
    const { facts } = memoryOpsRows(
      stats({
        queue: {
          ...stats().queue,
          pending: 4,
          running: 2,
          staleRunning: 1,
          open: 6,
          oldestPendingAt: '2026-12-22T08:00:00.000Z',
        },
      }),
      deps,
    );
    const rows = flat(facts);
    expect(rows['Jobs waiting']).toBe('4 items');
    expect(rows['Jobs running']).toBe('2 items');
    expect(rows['Jobs stuck']).toBe('1 items');
    expect(rows['Longest wait']).toBe('2h');
  });

  it('counts the raw input with units and gives each time its own row', () => {
    const { facts } = memoryOpsRows(stats(), deps);
    const rows = flat(facts);
    expect(rows['Messages recorded']).toBe('1,200 messages');
    expect(rows['Conversations recorded']).toBe('691 conversations');
    expect(rows['Observations']).toBe('400 notes');
    expect(rows['Last message']).toBe('at 2026-12-22');
    expect(rows['Last finished job']).toBe('at 2026-12-22');
    expect(rows['Last refreshed']).toBe('at 2026-12-22');
  });

  it('words each job type and status with the page words', () => {
    const { jobs } = memoryOpsRows(
      stats({
        queue: {
          ...stats().queue,
          byType: [{ type: 'observer', status: 'done', count: 9 }],
        },
      }),
      deps,
    );
    expect(jobs).toEqual([{ label: 'observer/done', value: '9 items', testid: 'memory-job-row' }]);
  });
});
