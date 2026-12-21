// Presentation shaping for the token trend and the model-share list, shared by the admin
// and portal overviews: the apps hand in their own API rows, the charts get ready-to-draw
// points. Nothing here recomputes a total the gateway already reports.
import { groupTopSlices, sliceColor } from './index.js';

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

/** A whole percent; a real but tiny share reads "<1%", never "0%". */
export function formatShare(share: number): string {
  if (share > 0 && share < 1) return '<1%';
  return `${Math.round(share)}%`;
}
