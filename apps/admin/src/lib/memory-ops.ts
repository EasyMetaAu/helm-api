// The "Operating details" of the memory page, as plain label / value rows in four titled
// groups: one fact per row, every count with its unit, no "a / b / c" pairs, and no row that
// says "0" about something that is not wrong. Pure: the page passes its translate function
// and formatters. These rows are for the operator who is chasing a problem; the numbers that
// matter to everyone live in the shared MemoryStats strip.

import type { MemoryStats } from '$lib/api/memory.js';

export type OpsRow = { label: string; value: string | null; testid?: string };
export type OpsGroup = {
  id: 'facts' | 'requests' | 'jobs' | 'times';
  title: string;
  rows: OpsRow[];
  /** One line shown instead of rows (nothing to list). */
  note?: string;
};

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

export function memoryOpsGroups(stats: MemoryStats, deps: OpsDeps): OpsGroup[] {
  const { tr, formatNumber: n, formatTime } = deps;
  const { coverage, sample, queue, activity } = stats;
  const facts = (count: number): string => tr('{count} facts', { count: n(count) });
  const times = (count: number): string => tr('{count} times', { count: n(count) });
  const items = (count: number): string => tr('{count} items', { count: n(count) });
  const time = (iso: string | null): string | null => (iso ? formatTime(iso) : null);
  const row = (label: string, value: string | null, testid?: string): OpsRow =>
    testid === undefined ? { label, value } : { label, value, testid };

  // 1. Facts: how many have a source; the rest only when there is something to look at.
  const factRows: OpsRow[] = [];
  if (coverage) {
    factRows.push(row(tr('Facts with a source'), facts(coverage.withSource)));
    if (coverage.withoutSource > 0)
      factRows.push(row(tr('Facts without a source'), facts(coverage.withoutSource)));
    if (coverage.pending > 0)
      factRows.push(row(tr('Facts waiting for a check'), facts(coverage.pending)));
    if (coverage.disabled > 0)
      factRows.push(row(tr('Facts on turned-off topics'), facts(coverage.disabled)));
  }

  // 2. The last requests: what memory did, then why it did nothing, then anything that failed.
  const requestRows: OpsRow[] = [];
  if (sample) {
    requestRows.push(
      row(tr('Could use memory'), times(sample.opportunities)),
      row(tr('Actually used memory'), times(sample.hydrated)),
      row(tr('Extra input tokens'), tr('{count} tokens', { count: n(sample.tokens) })),
    );
    for (const [reason, count] of Object.entries(sample.reasons ?? {}))
      requestRows.push(row(deps.reasonText(reason), times(count)));
    if (sample.queued > 0)
      requestRows.push(row(tr('Conversation text waiting'), times(sample.queued)));
    if (sample.failed > 0)
      requestRows.push(row(tr('Conversation text failed'), times(sample.failed)));
    if (sample.hydratedRequestUsd !== null && sample.hydratedRequestUsd > 0)
      requestRows.push(
        row(
          tr('Known cost of requests that used memory'),
          `$${sample.hydratedRequestUsd.toFixed(6)}`,
        ),
      );
  } else if (stats.sampleUnavailable) {
    requestRows.push(row(tr('Memory use'), tr('Unavailable')));
  }

  // 3. Background jobs: only what waits, runs, failed or is stuck.
  const jobRows: OpsRow[] = queue.byType
    .filter((entry) => entry.status !== 'done' && entry.count > 0)
    .map((entry) =>
      row(deps.jobWord(entry.type, entry.status), items(entry.count), 'memory-job-row'),
    );
  if (queue.staleRunning > 0) jobRows.push(row(tr('Jobs stuck'), items(queue.staleRunning)));
  const snapshot = Date.parse(stats.generatedAt);
  const oldest = queue.oldestPendingAt ? Date.parse(queue.oldestPendingAt) : Number.NaN;
  if (queue.pending > 0 && Number.isFinite(snapshot) && Number.isFinite(oldest))
    jobRows.push(row(tr('Longest wait'), age(Math.max(0, snapshot - oldest), tr)));

  // 4. Times: the ones the gateway has.
  const timeRows: OpsRow[] = [
    row(tr('Last message'), time(activity.lastMessageAt)),
    row(tr('Last observation'), time(activity.lastObservationAt)),
    row(tr('Last finished job'), time(queue.newestDoneAt)),
  ].filter((entry) => entry.value !== null);

  const groups: OpsGroup[] = [];
  // These counts cover every fact ever stored, replaced and deleted ones too, so they are
  // larger than the "Remembered" total on the page. The title says so.
  if (factRows.length > 0)
    groups.push({
      id: 'facts',
      title: tr('All facts, including replaced and deleted ones'),
      rows: factRows,
    });
  if (requestRows.length > 0)
    groups.push({
      id: 'requests',
      title: sample
        ? tr('Last {count} requests', { count: n(sample.requests) })
        : tr('Recent requests'),
      rows: requestRows,
    });
  groups.push(
    jobRows.length > 0
      ? { id: 'jobs', title: tr('Background jobs'), rows: jobRows }
      : {
          id: 'jobs',
          title: tr('Background jobs'),
          rows: [],
          note: tr('No waiting or stuck jobs'),
        },
  );
  if (timeRows.length > 0) groups.push({ id: 'times', title: tr('Times'), rows: timeRows });
  return groups;
}
