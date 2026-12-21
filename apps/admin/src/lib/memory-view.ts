// The admin Memory page's view state, kept in the URL so a refresh, back/forward and a
// copied link restore the same view: ?view=scope|key, plus the selected scope
// (?scope=account|project|resource|thread) or the selected key (?key=<id>). Pure
// functions only.
import type { MemoryStats } from '$lib/api/memory.js';

export type MemoryView = 'scope' | 'key';

/** One memory scope: the account plus the optional project / resource / thread levels. */
export interface SelectedScope {
  accountId: string;
  projectId: string | null;
  resourceId: string | null;
  threadId: string | null;
}

export interface MemoryQuery {
  view: MemoryView;
  scope: SelectedScope | null;
  key: string | null;
}

const SEPARATOR = '|';

function encodeScope(scope: SelectedScope): string {
  return [scope.accountId, scope.projectId, scope.resourceId, scope.threadId]
    .map((part) => encodeURIComponent(part ?? ''))
    .join(SEPARATOR);
}

function decodeScope(value: string | null): SelectedScope | null {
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
  const viewParam = sp.get('view');
  // /memory?key=<id> is the link a key's detail page has always used: it opens By Key.
  const view: MemoryView = viewParam === 'key' || (viewParam !== 'scope' && key) ? 'key' : 'scope';
  return {
    view,
    scope: view === 'scope' ? decodeScope(sp.get('scope')) : null,
    key: view === 'key' ? key : null,
  };
}

export function memorySearch(query: MemoryQuery): string {
  const qs = new URLSearchParams();
  if (query.view === 'key') {
    qs.set('view', 'key');
    if (query.key) qs.set('key', query.key);
  } else if (query.scope) {
    qs.set('scope', encodeScope(query.scope));
  }
  return qs.toString();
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
  if (stats === null) return { health: 'unknown', queueOpen: null, lagMs: null, lastActivityAt: null };
  const snapshot = Date.parse(stats.generatedAt);
  const oldest = stats.queue.oldestPendingAt ? Date.parse(stats.queue.oldestPendingAt) : NaN;
  const lagMs =
    Number.isFinite(snapshot) && Number.isFinite(oldest) ? Math.max(0, snapshot - oldest) : null;
  const moments = [
    stats.activity.lastMessageAt,
    stats.activity.lastObservationAt,
    stats.queue.newestDoneAt,
  ].filter((value): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value)));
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
