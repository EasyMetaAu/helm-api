// How a quota window is drawn, in the main account list and in the upstream-usage card alike:
// the coloured part is what is USED (the number beside it says the same), and it changes colour
// as the window fills up. One place for the thresholds, so the two tables can never disagree.

export type QuotaTone = 'ok' | 'warn' | 'danger';

/** One quota window as the tables draw it. `used` is 0–100. */
export interface QuotaWindowRow {
  key: string;
  label: string;
  used: number;
  resetText: string;
}

const clamp = (value: number): number => Math.min(100, Math.max(0, value));

/** The share already used, rounded to whole percent. */
export const wholePercent = (used: number): number => Math.round(clamp(used));

/** Calm to three quarters used, warning from there, danger from nine tenths. */
export function quotaTone(used: number): QuotaTone {
  if (used >= 90) return 'danger';
  if (used >= 75) return 'warn';
  return 'ok';
}

// The one place the bar colours are decided. A healthy bar is a calm muted slate: a full black
// bar on every healthy account is too heavy, and colour should mark the exception.
export const QUOTA_BAR_CLASS: Record<QuotaTone, string> = {
  ok: 'bg-ink-muted',
  warn: 'bg-warning',
  danger: 'bg-danger',
};

/** The drawn width: what is used. Untouched is an empty track; a little use is still visible. */
export const barWidth = (used: number): number => (used > 0 ? Math.max(2, clamp(used)) : 0);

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
