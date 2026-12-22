import { PERSISTED_SESSION_MAX_REVISIONS } from "./ports.js";

interface Revision {
  requestId: string;
  parentRequestId: string | null;
  bodyBytes: number | null;
}

// Rows are ascending. The newest suffix is only independent once every parent
// referenced by it is also in that suffix. This includes Responses branches
// which may skip over a checkpoint. Retire a long prefix from its tail so an
// interrupted batch never leaves a dangling parent.
export function retiredSegment<T extends Revision>(rows: readonly T[], limit: number): T[] {
  const unresolved = new Set<string>();
  let bytes = 0;
  let first = rows.length;
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index];
    if (!row) return [];
    // Earlier databases may not have byte counters. Treat unknown revisions as
    // a full window so they cannot permanently block rolling history.
    bytes += row.bodyBytes ?? limit;
    if (
      first < rows.length &&
      (bytes > limit || rows.length - index > PERSISTED_SESSION_MAX_REVISIONS)
    )
      break;
    unresolved.delete(row.requestId);
    if (row.parentRequestId !== null) unresolved.add(row.parentRequestId);
    if (unresolved.size === 0) first = index;
  }
  if (first === rows.length || first === 0) return [];
  return rows.slice(Math.max(0, first - 128), first);
}

interface Cursor {
  sequence: number;
  requestId: string;
  parentRequestId: string | null;
}

// Walk the target's own parent pointers, not the nearest unrelated root.
// Descending metadata is bounded to the checkpoint interval. Older chains fall
// back to the existing full-history budget rather than guessing an ancestor.
export function recoveryWindow(target: Cursor, previous: readonly Cursor[]) {
  let current = target;
  let count = 1;
  for (const row of previous) {
    if (current.parentRequestId === null) break;
    count++;
    if (row.requestId === current.parentRequestId) current = row;
  }
  if (current.parentRequestId !== null || current.sequence <= 1) return {};
  return { recoveryAfterSequence: current.sequence - 1, recoveryRevisionCount: count };
}
