import { describe, expect, it } from 'vitest';
import { formatShare, modelShareRows, rankModels, trendLegend, trendPoints } from './shape.js';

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

describe('rankModels', () => {
  const m = (name: string, tokens: number, cost: number | null = null) => ({ name, tokens, cost });

  it('ranks by tokens, gives each row its share, and has no Other bucket for a short list', () => {
    const ranking = rankModels([m('b', 25), m('a', 75)], { otherLabel: 'Other' });
    expect(ranking.top.map((r) => r.name)).toEqual(['a', 'b']);
    expect(ranking.top.map((r) => r.share)).toEqual([75, 25]);
    expect(ranking.other).toBeNull();
    expect(ranking.rest).toEqual([]);
  });

  it('keeps the top five, folds the rest into one Other row, and lists them in rest', () => {
    const models = Array.from({ length: 9 }, (_, i) => m(`m${i}`, 100 - i * 10, i));
    const ranking = rankModels(models, { otherLabel: '其他' });
    expect(ranking.top.map((r) => r.name)).toEqual(['m0', 'm1', 'm2', 'm3', 'm4']);
    expect(ranking.other?.name).toBe('其他');
    expect(ranking.other?.others).toBe(4);
    expect(ranking.other?.tokens).toBe(50 + 40 + 30 + 20);
    expect(ranking.other?.cost).toBe(5 + 6 + 7 + 8);
    // the expanded view: every folded model by name, still ranked, with its own share
    expect(ranking.rest.map((r) => r.name)).toEqual(['m5', 'm6', 'm7', 'm8']);
    expect(ranking.rest[0]?.share).toBeCloseTo((50 / 540) * 100);
    expect(ranking.other?.share).toBeCloseTo((140 / 540) * 100);
  });

  it('does not fold a single leftover model: a bucket of one is shown by name', () => {
    const ranking = rankModels(
      Array.from({ length: 6 }, (_, i) => m(`m${i}`, 10 - i)),
      { otherLabel: 'Other' },
    );
    expect(ranking.top).toHaveLength(6);
    expect(ranking.other).toBeNull();
    expect(ranking.rest).toEqual([]);
  });

  it('keeps cost unknown when no folded model had a price', () => {
    const ranking = rankModels(
      Array.from({ length: 8 }, (_, i) => m(`m${i}`, 10 - i)),
      { otherLabel: 'Other' },
    );
    expect(ranking.other?.cost).toBeNull();
  });

  it('keeps the total and does not mutate its input', () => {
    const models = Array.from({ length: 8 }, (_, i) => m(`m${i}`, 1 + i));
    const snapshot = models.map((x) => x.name);
    const ranking = rankModels(models, { otherLabel: 'Other' });
    expect(models.map((x) => x.name)).toEqual(snapshot);
    const sum = ranking.top.reduce((s, r) => s + r.tokens, 0) + (ranking.other?.tokens ?? 0);
    expect(sum).toBe(models.reduce((s, x) => s + x.tokens, 0));
  });

  it('drops zero-token models and returns nothing for an empty window', () => {
    expect(rankModels([m('x', 0)], { otherLabel: 'Other' }).top).toEqual([]);
    expect(rankModels([], { otherLabel: 'Other' }).top).toEqual([]);
  });

  it('gives every row the colour of its donut slice: palette by rank, grey for Other and its models', () => {
    const models = Array.from({ length: 8 }, (_, i) => m(`m${i}`, 100 - i * 10));
    const ranking = rankModels(models, { otherLabel: 'Other' });
    expect(ranking.top.map((r) => r.color)).toEqual([
      'var(--chart-1)',
      'var(--chart-2)',
      'var(--chart-3)',
      'var(--chart-4)',
      'var(--chart-5)',
    ]);
    expect(ranking.other?.color).toBe('var(--chart-other)');
    expect(ranking.rest.map((r) => r.color)).toEqual(Array(3).fill('var(--chart-other)'));
  });

  it('colours the rows exactly like modelShareRows, so the donut and the list always match', () => {
    for (const count of [2, 6, 9]) {
      const models = Array.from({ length: count }, (_, i) => m(`m${i}`, 100 - i * 7));
      const ranking = rankModels(models, { otherLabel: 'Other' });
      const donut = modelShareRows(models, { otherLabel: 'Other' });
      const listed = [...ranking.top, ...(ranking.other ? [ranking.other] : [])];
      expect(listed.map((r) => [r.name, r.color])).toEqual(donut.map((r) => [r.name, r.color]));
    }
  });
});

describe('trendLegend', () => {
  it('names the three trend series in the chart order with the chart colours, cached dashed', () => {
    const items = trendLegend({ input: 'In', cached: 'Cache', output: 'Out' });
    expect(items.map((i) => i.label)).toEqual(['In', 'Cache', 'Out']);
    expect(items.map((i) => i.color)).toEqual(['var(--chart-1)', 'var(--chart-3)', 'var(--chart-2)']);
    expect(items.map((i) => Boolean(i.dashed))).toEqual([false, true, false]);
  });
});
