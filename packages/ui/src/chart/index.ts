// Shared chart palette. The colours are CSS custom properties defined in helm.css
// (`--chart-1…6`, `--chart-other`), so every chart — trend series, donut slices,
// legends and tooltips — draws from ONE palette and re-themes in one place.

export const CHART_COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
  'var(--chart-6)',
] as const;

export const CHART_OTHER_COLOR = 'var(--chart-other)';

/** How many named slices a donut shows before the rest fold into "Other". */
export const DONUT_TOP_SLICES = 5;

/**
 * Slice colour by rank: named slices take the palette in order; the grouped "Other"
 * bucket (`isOther`) and anything past the palette are grey.
 */
export function sliceColor(index: number, isOther = false): string {
  return isOther ? CHART_OTHER_COLOR : (CHART_COLORS[index] ?? CHART_OTHER_COLOR);
}

/**
 * Presentation-only grouping: sort by value (largest first), keep the top N and merge
 * the remainder into one bucket built by `other`. The input is not mutated and the total
 * is preserved. Nothing is grouped when there are N or fewer items, or when exactly one
 * item would be left over (a bucket of one is just that item, shown by name).
 */
export function groupTopSlices<T>(
  items: readonly T[],
  opts: { top?: number; value: (item: T) => number; other: (rest: T[]) => T },
): T[] {
  const top = opts.top ?? DONUT_TOP_SLICES;
  const sorted = [...items].sort((a, b) => opts.value(b) - opts.value(a));
  if (sorted.length <= top + 1) return sorted;
  return [...sorted.slice(0, top), opts.other(sorted.slice(top))];
}
