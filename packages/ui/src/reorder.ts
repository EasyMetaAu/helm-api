// Pure helpers for drag-to-reorder lists: the drag handle, the keyboard fallback and the
// list update all go through these, so every way of reordering gives the same result.

/** A copy of `list` with the item at `from` moved to `to`; an invalid move returns an unchanged copy. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  if (from === to || from < 0 || to < 0 || from >= next.length || to >= next.length) return next;
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved as T);
  return next;
}

/** Where a key press on a drag handle moves the item, or null when the key does nothing. */
export function keyboardTarget(key: string, index: number, length: number): number | null {
  let target: number;
  if (key === 'ArrowUp') target = index - 1;
  else if (key === 'ArrowDown') target = index + 1;
  else if (key === 'Home') target = 0;
  else if (key === 'End') target = length - 1;
  else return null;
  return target < 0 || target >= length || target === index ? null : target;
}

/** The row a dragged item lands on: the first row whose middle is below the pointer. */
export function dropIndex(rows: ReadonlyArray<{ top: number; height: number }>, y: number): number {
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i] as { top: number; height: number };
    if (y < row.top + row.height / 2) return i;
  }
  return rows.length - 1;
}
