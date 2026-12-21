import { describe, expect, it } from 'vitest';
import { CHART_COLORS, CHART_OTHER_COLOR, groupTopSlices, sliceColor } from './index.js';

type Slice = { name: string; tokens: number; models?: number };

const slice = (name: string, tokens: number): Slice => ({ name, tokens });
const other = (rest: Slice[]): Slice => ({
  name: 'Other',
  tokens: rest.reduce((sum, r) => sum + r.tokens, 0),
  models: rest.length,
});

describe('chart palette', () => {
  it('points every categorical colour at a --chart-N token', () => {
    expect(CHART_COLORS).toEqual([
      'var(--chart-1)',
      'var(--chart-2)',
      'var(--chart-3)',
      'var(--chart-4)',
      'var(--chart-5)',
      'var(--chart-6)',
    ]);
    expect(CHART_OTHER_COLOR).toBe('var(--chart-other)');
  });

  it('colours named slices by rank and the grouped "Other" bucket grey', () => {
    expect(sliceColor(0)).toBe('var(--chart-1)');
    expect(sliceColor(4)).toBe('var(--chart-5)');
    expect(sliceColor(5)).toBe('var(--chart-6)'); // a lone sixth model keeps its own colour
    expect(sliceColor(5, true)).toBe(CHART_OTHER_COLOR);
    expect(sliceColor(9)).toBe(CHART_OTHER_COLOR); // beyond the palette
  });
});

describe('groupTopSlices', () => {
  const value = (s: Slice) => s.tokens;

  it('keeps everything when there are at most N slices', () => {
    const items = [slice('a', 3), slice('b', 5), slice('c', 1)];
    expect(groupTopSlices(items, { top: 5, value, other })).toEqual([
      slice('b', 5),
      slice('a', 3),
      slice('c', 1),
    ]);
  });

  it('keeps the top 5 by value and folds the rest into one "Other" bucket', () => {
    const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((n, i) => slice(n, (i + 1) * 10));
    const grouped = groupTopSlices(items, { top: 5, value, other });
    expect(grouped.map((g) => g.name)).toEqual(['g', 'f', 'e', 'd', 'c', 'Other']);
    expect(grouped.at(-1)).toEqual({ name: 'Other', tokens: 30, models: 2 });
  });

  it('shows a single leftover model by name instead of an "Other" bucket of one', () => {
    const items = Array.from({ length: 6 }, (_, i) => slice(`m${i}`, i + 1));
    const grouped = groupTopSlices(items, { value, other });
    expect(grouped.map((g) => g.name)).toEqual(['m5', 'm4', 'm3', 'm2', 'm1', 'm0']);
  });

  it('does not mutate its input and preserves the total', () => {
    const items = Array.from({ length: 8 }, (_, i) => slice(`m${i}`, i + 1));
    const copy = [...items];
    const grouped = groupTopSlices(items, { top: 5, value, other });
    expect(items).toEqual(copy);
    expect(grouped.reduce((s, g) => s + g.tokens, 0)).toBe(36);
  });

  it('defaults to the top 5', () => {
    const items = Array.from({ length: 7 }, (_, i) => slice(`m${i}`, i + 1));
    expect(groupTopSlices(items, { value, other })).toHaveLength(6);
    expect(groupTopSlices(items, { value, other }).at(-1)?.name).toBe('Other');
  });
});
