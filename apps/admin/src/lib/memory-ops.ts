// The "Operating details" of the memory page, as plain label / value rows: one fact per row,
// every count with its unit, no "a / b / c" pairs. Pure: the page passes its translate
// function and formatters. These rows are for the operator who is chasing a problem; the
// numbers that matter to everyone live in the shared MemoryStats strip.

import type { MemoryStats } from '$lib/api/memory.js';

export type OpsRow = { label: string; value: string | null; testid?: string };

export interface OpsDeps {
  tr: (key: string, vars?: Record<string, string | number | undefined>) => string;
  formatNumber: (value: number) => string;
  formatTime: (iso: string) => string;
  /** A raw skip reason as one sentence (unknown reasons come back as they are). */
  reasonText: (reason: string) => string;
  /** "Capturing memory · Queued" for one background job type and status. */
  jobWord: (type: string, status: string) => string;
}

/** A wait as "<1m" / "5m" / "2h" / "3d". */
function age(ms: number, tr: OpsDeps['tr']): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return tr('<1m');
  if (minutes < 60) return tr('{count}m', { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return tr('{count}h', { count: hours });
  return tr('{count}d', { count: Math.floor(hours / 24) });
}

export function memoryOpsRows(
  stats: MemoryStats,
  deps: OpsDeps,
): { facts: OpsRow[]; reasons: OpsRow[]; jobs: OpsRow[] } {
  const { tr, formatNumber: n, formatTime } = deps;
  const { coverage, sample, queue, storage, activity } = stats;
  const time = (iso: string | null): string | null => (iso ? formatTime(iso) : null);
  const facts = (count: number): string => tr('{count} facts', { count: n(count) });
  const times = (count: number): string => tr('{count} times', { count: n(count) });
  const items = (count: number): string => tr('{count} items', { count: n(count) });

  const rows: OpsRow[] = [];
  if (coverage) {
    rows.push(
      { label: tr('Facts with a source'), value: facts(coverage.withSource) },
      { label: tr('Facts without a source'), value: facts(coverage.withoutSource) },
      { label: tr('Facts waiting for a check'), value: facts(coverage.pending) },
      { label: tr('Facts on turned-off topics'), value: facts(coverage.disabled) },
    );
  }
  if (sample) {
    rows.push(
      {
        label: tr('Last {count} requests', { count: n(sample.requests) }),
        value: tr('Could use memory {could} times, did {did} times', {
          could: n(sample.opportunities),
          did: n(sample.hydrated),
        }),
      },
      { label: tr('Conversation text recorded'), value: times(sample.stored) },
      { label: tr('Conversation text waiting'), value: times(sample.queued) },
      { label: tr('Conversation text failed'), value: times(sample.failed) },
      ...(sample.hydratedRequestUsd === null
        ? []
        : [
            {
              label: tr('Known cost of requests that used memory'),
              value: `$${sample.hydratedRequestUsd.toFixed(6)}`,
            },
          ]),
      { label: tr('Extra input tokens'), value: tr('{count} tokens', { count: n(sample.tokens) }) },
    );
  } else if (stats.sampleUnavailable) {
    rows.push({ label: tr('Recent requests'), value: tr('Unavailable') });
  }

  const snapshot = Date.parse(stats.generatedAt);
  const oldest = queue.oldestPendingAt ? Date.parse(queue.oldestPendingAt) : Number.NaN;
  rows.push(
    { label: tr('Jobs waiting'), value: items(queue.pending) },
    { label: tr('Jobs running'), value: items(queue.running) },
    { label: tr('Jobs stuck'), value: items(queue.staleRunning) },
    {
      label: tr('Longest wait'),
      value:
        Number.isFinite(snapshot) && Number.isFinite(oldest)
          ? age(Math.max(0, snapshot - oldest), tr)
          : null,
    },
    {
      label: tr('Messages recorded'),
      value: tr('{count} messages', { count: n(storage.messages) }),
    },
    {
      label: tr('Conversations recorded'),
      value: tr('{count} conversations', { count: n(storage.threads) }),
    },
    { label: tr('Observations'), value: tr('{count} notes', { count: n(storage.observations) }) },
    { label: tr('Last message'), value: time(activity.lastMessageAt) },
    { label: tr('Last observation'), value: time(activity.lastObservationAt) },
    { label: tr('Last finished job'), value: time(queue.newestDoneAt) },
    { label: tr('Last refreshed'), value: time(stats.generatedAt) },
  );

  return {
    facts: rows,
    reasons: Object.entries(sample?.reasons ?? {}).map(([reason, count]) => ({
      label: deps.reasonText(reason),
      value: times(count),
    })),
    jobs: queue.byType.map((row) => ({
      label: deps.jobWord(row.type, row.status),
      value: items(row.count),
      testid: 'memory-job-row',
    })),
  };
}
