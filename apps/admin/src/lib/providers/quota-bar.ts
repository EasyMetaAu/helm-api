// How a quota window is drawn, in the main account list and in the upstream-usage card alike:
// the bar is what is LEFT (the number beside it says the same), and it changes colour as that
// runs low. One place for the thresholds, so the two tables can never disagree.

export type QuotaTone = 'ok' | 'warn' | 'danger';

/** One quota window as the tables draw it. `used` is 0–100. */
export interface QuotaWindowRow {
  key: string;
  label: string;
  used: number;
  resetText: string;
}

const clamp = (value: number): number => Math.min(100, Math.max(0, value));

/** The share still available, rounded to whole percent. */
export const leftPercent = (used: number): number => Math.round(100 - clamp(used));

/** Calm until a quarter is left, warning from there, danger when a tenth or less is left. */
export function quotaTone(used: number): QuotaTone {
  const left = 100 - clamp(used);
  if (left <= 10) return 'danger';
  if (left <= 25) return 'warn';
  return 'ok';
}

// The one place the bar colours are decided. A healthy bar is a calm muted slate: a full black
// bar on every healthy account is too heavy, and colour should mark the exception.
export const QUOTA_BAR_CLASS: Record<QuotaTone, string> = {
  ok: 'bg-ink-muted',
  warn: 'bg-warning',
  danger: 'bg-danger',
};

/** The drawn width: what is left, with a thin sliver at zero so the bar still reads as a bar. */
export const barWidth = (used: number): number => Math.max(2, 100 - clamp(used));

/** At most this many bars per row; the rest become a "+N". */
export const MAX_BARS = 2;

/** The tightest windows win and keep their own order; the others are only counted. */
export function shownWindows(windows: QuotaWindowRow[]): {
  shown: QuotaWindowRow[];
  hidden: QuotaWindowRow[];
} {
  if (windows.length <= MAX_BARS) return { shown: windows, hidden: [] };
  const tightest = new Set([...windows].sort((a, b) => b.used - a.used).slice(0, MAX_BARS));
  return {
    shown: windows.filter((w) => tightest.has(w)),
    hidden: windows.filter((w) => !tightest.has(w)),
  };
}
