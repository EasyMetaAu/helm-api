// "N unsaved changes" counting for the edit shell. The pages keep a copy of what the
// server has saved next to the working copy; these helpers say how many things differ.

/** Deep equality for plain JSON-like data. A key whose value is `undefined` counts as absent. */
export function isEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => isEqual(item, b[i]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if (!isEqual(left[key], right[key])) return false;
  }
  return true;
}

/**
 * Changes between two lists of keyed items: every item that was added, removed or edited
 * counts once, and a different order of the items that stayed counts once more.
 */
export function countKeyedChanges<T>(
  baseline: readonly T[],
  current: readonly T[],
  keyOf: (item: T) => string,
): number {
  const before = new Map(baseline.map((item) => [keyOf(item), item]));
  const after = new Map(current.map((item) => [keyOf(item), item]));
  let count = 0;
  for (const [key, item] of before) {
    const next = after.get(key);
    if (next === undefined || !isEqual(item, next)) count += 1;
  }
  for (const key of after.keys()) {
    if (!before.has(key)) count += 1;
  }
  const keptBefore = [...before.keys()].filter((key) => after.has(key));
  const keptAfter = [...after.keys()].filter((key) => before.has(key));
  if (keptBefore.some((key, i) => key !== keptAfter[i])) count += 1;
  return count;
}

/** How many top-level fields differ between the saved object and the working copy. */
export function countFieldChanges(
  baseline: Record<string, unknown>,
  current: Record<string, unknown>,
): number {
  const keys = new Set([...Object.keys(baseline), ...Object.keys(current)]);
  let count = 0;
  for (const key of keys) {
    if (!isEqual(baseline[key], current[key])) count += 1;
  }
  return count;
}
