// The admin Memory page's view state, kept in the URL so a refresh, back/forward and a
// copied link restore the same view. Two levels:
//
//   /memory                      the list, on the Scope tab or (?tab=key) the Key tab
//   /memory?scope=<scopeId>      one scope's page   (or ?key=<keyId> for one key's page)
//        &q=<text>&status=<s>    its facts filter (search text, status; Active is the default)
//
// Pure functions only.
import type { FactStatusFilter, MemoryStats } from '$lib/api/memory.js';

export type MemoryTab = 'scope' | 'key';

/** One memory scope: the account plus the optional project / resource / thread levels. */
export interface SelectedScope {
  accountId: string;
  projectId: string | null;
  resourceId: string | null;
  threadId: string | null;
}

export interface MemoryQuery {
  /** Which list the page shows (and which tab a record page returns to). */
  tab: MemoryTab;
  /** Level 2 by scope, or null. */
  scope: SelectedScope | null;
  /** Level 2 by key, or null. */
  key: string | null;
  /** The facts search text of a record page ('' = none). */
  search: string;
  /** The facts status filter of a record page. */
  status: FactStatusFilter;
}

const SEPARATOR = '|';

export const FACT_STATUSES: readonly FactStatusFilter[] = [
  'active',
  'superseded',
  'archived',
  'pruned',
  'all',
];

/** One string for one scope: the `?scope=` URL value and the picker option value. */
export function scopeId(scope: SelectedScope): string {
  return [scope.accountId, scope.projectId, scope.resourceId, scope.threadId]
    .map((part) => encodeURIComponent(part ?? ''))
    .join(SEPARATOR);
}

export function parseScopeId(value: string | null): SelectedScope | null {
  if (!value) return null;
  const parts = value.split(SEPARATOR);
  if (parts.length !== 4) return null;
  try {
    const [accountId, projectId, resourceId, threadId] = parts.map((part) =>
      decodeURIComponent(part),
    );
    if (!accountId) return null;
    return {
      accountId,
      projectId: projectId || null,
      resourceId: resourceId || null,
      threadId: threadId || null,
    };
  } catch {
    return null;
  }
}

export function parseMemoryQuery(sp: URLSearchParams): MemoryQuery {
  const key = sp.get('key')?.trim() || null;
  const scope = key ? null : parseScopeId(sp.get('scope'));
  // `view=` is the old name of `tab=`; /memory?key=<id> has always opened a key's memory.
  const tabParam = sp.get('tab') ?? sp.get('view');
  const tab: MemoryTab = key || tabParam === 'key' ? 'key' : 'scope';
  const statusParam = sp.get('status');
  const status = FACT_STATUSES.find((value) => value === statusParam) ?? 'active';
  return { tab, scope, key, search: sp.get('q')?.trim() ?? '', status };
}

export function memorySearch(query: MemoryQuery): string {
  const qs = new URLSearchParams();
  if (query.key) qs.set('key', query.key);
  else if (query.scope) qs.set('scope', scopeId(query.scope));
  else if (query.tab === 'key') qs.set('tab', 'key');
  if (query.key || query.scope) {
    const search = query.search.trim();
    if (search) qs.set('q', search);
    if (query.status !== 'active') qs.set('status', query.status);
  }
  return qs.toString();
}

export type ScopeLevel = 'project' | 'resource' | 'thread';

/** The levels a scope really has (project, resource, thread), so a screen labels only those. */
export function scopeParts(scope: SelectedScope): { kind: ScopeLevel; value: string }[] {
  const levels: [ScopeLevel, string | null][] = [
    ['project', scope.projectId],
    ['resource', scope.resourceId],
    ['thread', scope.threadId],
  ];
  return levels.flatMap(([kind, value]) => (value === null ? [] : [{ kind, value }]));
}

/** The present levels joined as "project · resource · thread"; empty for an account-wide scope. */
export function scopePath(scope: SelectedScope): string {
  return scopeParts(scope)
    .map((part) => part.value)
    .join(' · ');
}

/** Up to this many items are shown as pills in a row; more become a searchable select. */
export const PICKER_PILL_LIMIT = 6;

export function pickerMode(count: number): 'pills' | 'select' {
  return count <= PICKER_PILL_LIMIT ? 'pills' : 'select';
}

export function sameScope(a: SelectedScope, b: SelectedScope): boolean {
  return (
    a.accountId === b.accountId &&
    a.projectId === b.projectId &&
    a.resourceId === b.resourceId &&
    a.threadId === b.threadId
  );
}

export interface MemoryStatusSummary {
  /** `warn` when a job has been running too long; `unknown` before stats arrive. */
  health: 'ok' | 'warn' | 'unknown';
  queueOpen: number | null;
  /** How long the oldest waiting job has waited, measured at the stats snapshot. */
  lagMs: number | null;
  /** The newest of: last message, last observation, last finished job. */
  lastActivityAt: string | null;
}

export function memoryStatusSummary(stats: MemoryStats | null): MemoryStatusSummary {
  if (stats === null)
    return { health: 'unknown', queueOpen: null, lagMs: null, lastActivityAt: null };
  const snapshot = Date.parse(stats.generatedAt);
  const oldest = stats.queue.oldestPendingAt ? Date.parse(stats.queue.oldestPendingAt) : NaN;
  const lagMs =
    Number.isFinite(snapshot) && Number.isFinite(oldest) ? Math.max(0, snapshot - oldest) : null;
  const moments = [
    stats.activity.lastMessageAt,
    stats.activity.lastObservationAt,
    stats.queue.newestDoneAt,
  ].filter(
    (value): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value)),
  );
  const lastActivityAt = moments.reduce<string | null>(
    (latest, value) => (latest === null || Date.parse(value) > Date.parse(latest) ? value : latest),
    null,
  );
  return {
    health: stats.queue.staleRunning > 0 ? 'warn' : 'ok',
    queueOpen: stats.queue.open,
    lagMs,
    lastActivityAt,
  };
}
