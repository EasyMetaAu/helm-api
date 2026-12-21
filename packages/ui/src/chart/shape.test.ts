import { describe, expect, it } from 'vitest';
import { formatShare, modelShareRows, trendPoints } from './shape.js';

describe('trendPoints', () => {
  it('turns buckets into dated points in time order, keeping the four numbers', () => {
    const points = trendPoints([
      {
        bucketStartMs: 2000,
        promptTokens: 20,
        completionTokens: 2,
        cachedTokens: 10,
        costUsd: 0.5,
      },
      {
        bucketStartMs: 1000,
        promptTokens: 10,
        completionTokens: 1,
        cachedTokens: 0,
        costUsd: null,
      },
    ]);
    expect(points.map((p) => p.date.getTime())).toEqual([1000, 2000]);
    expect(points[1]).toMatchObject({ input: 20, output: 2, cached: 10, cost: 0.5 });
    expect(points[0]?.cost).toBeNull();
  });

  it('does not mutate its input', () => {
    const input = [
      { bucketStartMs: 2, promptTokens: 1, completionTokens: 1, cachedTokens: 0, costUsd: 0 },
      { bucketStartMs: 1, promptTokens: 1, completionTokens: 1, cachedTokens: 0, costUsd: 0 },
    ];
    trendPoints(input);
    expect(input[0]?.bucketStartMs).toBe(2);
  });

  it('returns nothing for no buckets', () => {
    expect(trendPoints([])).toEqual([]);
  });
});

describe('modelShareRows', () => {
  const m = (name: string, tokens: number, cost: number | null = null) => ({ name, tokens, cost });

  it('ranks by tokens, gives each row its share and a palette colour', () => {
    const rows = modelShareRows([m('b', 25), m('a', 75)], { otherLabel: 'Other' });
    expect(rows.map((r) => r.name)).toEqual(['a', 'b']);
    expect(rows.map((r) => r.share)).toEqual([75, 25]);
    expect(rows[0]?.color).toBe('var(--chart-1)');
    expect(rows[1]?.color).toBe('var(--chart-2)');
  });

  it('keeps the top five and folds the rest into one grey Other row with a summed cost', () => {
    const models = Array.from({ length: 8 }, (_, i) => m(`m${i}`, 100 - i * 10, i));
    const rows = modelShareRows(models, { otherLabel: '其他' });
    expect(rows).toHaveLength(6);
    const other = rows[5]!;
    expect(other.name).toBe('其他');
    expect(other.others).toBe(3);
    expect(other.tokens).toBe(50 + 40 + 30);
    expect(other.cost).toBe(5 + 6 + 7);
    expect(other.color).toBe('var(--chart-other)');
    expect(rows.reduce((s, r) => s + r.tokens, 0)).toBe(models.reduce((s, r) => s + r.tokens, 0));
  });

  it('keeps cost unknown when no folded model had a price', () => {
    const models = Array.from({ length: 7 }, (_, i) => m(`m${i}`, 10 - i));
    expect(modelShareRows(models, { otherLabel: 'Other' })[5]?.cost).toBeNull();
  });

  it('drops zero-token models and handles an empty list without dividing by zero', () => {
    expect(modelShareRows([m('x', 0)], { otherLabel: 'Other' })).toEqual([]);
    expect(modelShareRows([], { otherLabel: 'Other' })).toEqual([]);
  });
});

describe('formatShare', () => {
  it('rounds to a whole percent and never shows a real share as 0%', () => {
    expect(formatShare(75.4)).toBe('75%');
    expect(formatShare(0.2)).toBe('<1%');
    expect(formatShare(0)).toBe('0%');
    expect(formatShare(100)).toBe('100%');
  });
});
