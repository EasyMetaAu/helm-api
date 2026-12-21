// Presentation shaping for the token trend and the model-share list, shared by the admin
// and portal overviews: the apps hand in their own API rows, the charts get ready-to-draw
// points. Nothing here recomputes a total the gateway already reports.
import { CHART_COLORS, DONUT_TOP_SLICES, groupTopSlices, sliceColor } from './index.js';

export interface TrendBucketInput {
  bucketStartMs: number;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  costUsd: number | null;
}

export interface TrendPoint {
  date: Date;
  input: number;
  output: number;
  cached: number;
  /** null = the bucket had no priced request (not the same as free). */
  cost: number | null;
}

export function trendPoints(buckets: readonly TrendBucketInput[]): TrendPoint[] {
  return [...buckets]
    .sort((a, b) => a.bucketStartMs - b.bucketStartMs)
    .map((b) => ({
      date: new Date(b.bucketStartMs),
      input: b.promptTokens,
      output: b.completionTokens,
      cached: b.cachedTokens,
      cost: b.costUsd,
    }));
}

export interface ModelShareInput {
  name: string;
  tokens: number;
  cost: number | null;
}

export interface ModelShareRow extends ModelShareInput {
  /** Percent of all tokens, 0-100 (unrounded). */
  share: number;
  color: string;
  /** Set on the folded "Other" row: how many models it holds. */
  others?: number;
}

/** Top five models by tokens with a palette colour each; the rest fold into one grey row. */
export function modelShareRows(
  models: readonly ModelShareInput[],
  opts: { otherLabel: string },
): ModelShareRow[] {
  const used = models.filter((m) => m.tokens > 0);
  const total = used.reduce((sum, m) => sum + m.tokens, 0);
  if (total === 0) return [];
  const grouped = groupTopSlices<ModelShareInput & { others?: number }>(used, {
    value: (m) => m.tokens,
    other: (rest) => ({
      name: opts.otherLabel,
      tokens: rest.reduce((sum, m) => sum + m.tokens, 0),
      cost: rest.some((m) => m.cost !== null)
        ? rest.reduce((sum, m) => sum + (m.cost ?? 0), 0)
        : null,
      others: rest.length,
    }),
  });
  return grouped.map((m, i) => ({
    ...m,
    share: (m.tokens / total) * 100,
    color: sliceColor(i, Boolean(m.others)),
  }));
}

export interface ModelRankRow extends ModelShareInput {
  /** Percent of all tokens, 0-100 (unrounded). */
  share: number;
  /** Set on the folded "Other" row: how many models it holds. */
  others?: number;
  /** The colour of this row's donut slice (the folded models share Other's grey). */
  color?: string;
}

export interface ModelRanking {
  /** The top models by tokens, largest first. */
  top: ModelRankRow[];
  /** One row that sums every model below the top; null when nothing is folded. */
  other: ModelRankRow | null;
  /** The folded models by name (largest first), for the expanded view. */
  rest: ModelRankRow[];
}

/**
 * Ranked-bar view of tokens by model: the top five (default) by name, then one "Other" row
 * for the rest, plus the folded models themselves so the list can expand in place. Like
 * `modelShareRows`, a leftover of exactly one model is shown by name instead of as a bucket.
 */
export function rankModels(
  models: readonly ModelShareInput[],
  opts: { otherLabel: string; top?: number },
): ModelRanking {
  const used = models.filter((m) => m.tokens > 0);
  const total = used.reduce((sum, m) => sum + m.tokens, 0);
  if (total === 0) return { top: [], other: null, rest: [] };
  const limit = opts.top ?? DONUT_TOP_SLICES;
  const sorted = [...used].sort((a, b) => b.tokens - a.tokens);
  const withShare = (m: ModelShareInput, color: string): ModelRankRow => ({
    ...m,
    share: (m.tokens / total) * 100,
    color,
  });
  if (sorted.length <= limit + 1) {
    return { top: sorted.map((m, i) => withShare(m, sliceColor(i))), other: null, rest: [] };
  }
  const folded = sorted.slice(limit);
  const tokens = folded.reduce((sum, m) => sum + m.tokens, 0);
  return {
    top: sorted.slice(0, limit).map((m, i) => withShare(m, sliceColor(i))),
    other: {
      ...withShare(
        {
          name: opts.otherLabel,
          tokens,
          cost: folded.some((m) => m.cost !== null)
            ? folded.reduce((sum, m) => sum + (m.cost ?? 0), 0)
            : null,
        },
        sliceColor(limit, true),
      ),
      others: folded.length,
    },
    rest: folded.map((m) => withShare(m, sliceColor(limit, true))),
  };
}

/** A whole percent; a real but tiny share reads "<1%", never "0%". */
export function formatShare(share: number): string {
  if (share > 0 && share < 1) return '<1%';
  return `${Math.round(share)}%`;
}

/**
 * The key to the token trend chart (input, cached, output), with the colours the chart draws
 * them in. The names come from the app so they follow the language.
 */
export function trendLegend(names: {
  input: string;
  cached: string;
  output: string;
}): Array<{ label: string; color: string; dashed?: boolean }> {
  return [
    { label: names.input, color: CHART_COLORS[0] },
    { label: names.cached, color: CHART_COLORS[2], dashed: true },
    { label: names.output, color: CHART_COLORS[1] },
  ];
}
