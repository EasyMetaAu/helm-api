// The x axis of the token trend chart: how many ticks to keep and how a tick reads. Shared by
// the chart component and by both apps' dashboard helpers (which re-export it).
import { formatClock, formatDayTick } from './format.js';

export type TrendBucket = 'hour' | 'day';
export type TrendPointLike = { date: Date };

// Thin a bucket series down to at most `maxTicks` axis ticks, always keeping the
// last point so the axis ends on "now".
export function trendAxisTicks<T extends TrendPointLike>(
  points: readonly T[],
  maxTicks = 7,
): Date[] {
  const ticks = points.map((p) => p.date).filter((d) => !Number.isNaN(d.getTime()));
  if (ticks.length <= maxTicks) return ticks;

  const last = ticks.length - 1;
  const step = Math.ceil(last / (maxTicks - 1));
  const thinned = ticks.filter((_, i) => i % step === 0);
  const tail = ticks[last];
  if (tail && thinned.at(-1)?.getTime() !== tail.getTime()) thinned.push(tail);
  return thinned;
}

export function formatTrendTick(
  date: Date,
  bucket: TrendBucket,
  locale?: string,
  timeZone?: string,
): string {
  return bucket === 'day'
    ? formatDayTick(date, locale, timeZone)
    : formatClock(date, locale, timeZone);
}
