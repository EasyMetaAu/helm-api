// Shared display formatters for the admin and the portal. Read-only presentation — never
// re-computes backend figures, only renders them. The default language is the app's active
// one (see `env.ts`); the apps re-export this module as their `$lib/format`.

import { get } from 'svelte/store';
import { locale as activeLocale } from './env.js';

export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// Format a USD cost for the requests table / cost breakdown.
//
// WHY adaptive precision: relay models can be extraordinarily cheap (a DeepSeek
// completion costs ~$0.0000244). A fixed `toFixed(4)` renders every sub-$0.0001
// cost as "$0.0000" — indistinguishable from free, which made operators think
// cost tracking was broken when it was merely invisible. We instead widen the
// decimal places for small magnitudes so any non-zero cost shows ≥2 significant
// figures, while normal/large costs stay at a clean 2–4 decimals.
//
// Sentinels:
//   • null / undefined / NaN → "—"  (NOT measured — distinct from a measured 0;
//     mirrors the backend's null-vs-0 cost invariant, docs/07).
//   • exactly 0              → "$0.00" (measured zero / free).
export function formatUsd(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  if (n === 0) return '$0.00';

  const abs = Math.abs(n);
  let decimals: number;
  if (abs >= 1) {
    decimals = 2;
  } else {
    // Enough places to show ~3 significant figures: e.g. 0.0000244 → 7 places.
    // Math.floor(log10(abs)) is the exponent of the leading digit (-5 for 2.4e-5);
    // 2 places past it captures three significant figures. Clamp to [2, 10].
    decimals = Math.min(10, Math.max(2, 2 - Math.floor(Math.log10(abs))));
  }

  // Trim trailing zeros beyond the 2nd decimal so "$0.00000340" → "$0.0000034"
  // and "$12.50" stays "$12.50" (a minimum of 2 decimals is always kept).
  let s = n.toFixed(decimals);
  if (s.includes('.')) {
    s = s.replace(/(\.\d{2}\d*?)0+$/, '$1');
  }
  return `$${s}`;
}

// One cost format for a list column, so digits line up row to row: 4 decimals under $1,
// 2 from $1 up. A real cost below $0.0001 reads "<$0.0001" (never "$0.0000", which looks
// free). Same sentinels as `formatUsd`: unknown → "—", a measured zero → "$0.00".
export function formatUsdFixed(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  if (n === 0) return '$0.00';
  const abs = Math.abs(n);
  if (abs >= 1) return `$${n.toFixed(2)}`;
  if (abs < 0.0001) return '<$0.0001';
  return `$${n.toFixed(4)}`;
}

// A request id as `head…tail` (first 8 and last 4 characters), so two ids that start alike
// still differ. A short id stays whole; the full id rides the row's tooltip.
export function shortRequestId(id: string | null | undefined): string {
  if (!id) return '';
  // Written out here (not `shortenIdentifier` from @helm/ui): this module is imported by
  // plain-node tests, which cannot load the Svelte components @helm/ui re-exports.
  return id.length <= 8 + 4 + 1 ? id : `${id.slice(0, 8)}…${id.slice(-4)}`;
}

// A session for a list row: a label a person wrote ("Support case 42") as it is; an id-like
// one (no spaces; the gateway may have clipped it already) as `head…tail` of the full ref.
// The row carries the full value in `title`.
export function shortSessionLabel(label: string | null | undefined, ref?: string | null): string {
  if (!label) return shortRequestId(ref);
  return /\s/.test(label) ? label : shortRequestId(ref || label);
}

// Compact token count for the dashboard stat cards + chart axes/tooltips. Token
// totals run large (millions), so a raw "1234567" is unreadable on a card; we
// abbreviate to ~3 significant figures with a K/M/B suffix (1.23M, 34.5K), the
// same convention the reference dashboard uses. The SINGLE source of truth for
// rendering a token COUNT — never re-summed here, only formatted.
//
// Sentinels mirror formatUsd: null/undefined/NaN → "—" (not measured); a measured
// 0 → "0" (distinct). Negative inputs are clamped to 0 (a count is never < 0).
export function formatTokens(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  const v = Math.max(0, n);
  if (v < 1000) return String(Math.round(v));
  // Pick the largest unit that leaves a value ≥ 1, then show ~3 sig-figs: one
  // decimal under 100 (12.3K), none at/above (345K). Trailing ".0" is trimmed.
  const units: Array<{ limit: number; suffix: string }> = [
    { limit: 1_000_000_000, suffix: 'B' },
    { limit: 1_000_000, suffix: 'M' },
    { limit: 1_000, suffix: 'K' },
  ];
  for (const { limit, suffix } of units) {
    if (v >= limit) {
      const scaled = v / limit;
      const s = scaled >= 100 ? String(Math.round(scaled)) : scaled.toFixed(1).replace(/\.0$/, '');
      return `${s}${suffix}`;
    }
  }
  return String(Math.round(v));
}

// Generic compact count (requests, errors, rows…): the abbreviation rules are
// identical to token counts, so this is the same function under a name that
// doesn't lie about what it formats. Callers pick the alias that matches the
// quantity so a future divergence (e.g. tokens gaining a unit suffix) only has
// to touch one signature.
export const formatCount = formatTokens;

// Compact durations for narrow UI surfaces. Preserve millisecond
// precision below one second, then use one decimal at larger units so operators
// can compare values quickly without scanning long raw millisecond numbers.
export function formatDurationMs(ms: number): string {
  const value = Math.max(0, ms);
  if (value < 1000) return `${Math.round(value)}ms`;

  const unit = value < 60_000 ? 's' : 'min';
  const divisor = value < 60_000 ? 1000 : 60_000;
  const scaled = (value / divisor).toFixed(1).replace(/\.0$/, '');
  return `${scaled}${unit}`;
}

// True generation throughput (tokens/sec) for the dashboard "Avg TPS" card, the
// request-list TPS column, and the detail card. The SINGLE source of truth for
// rendering a TPS value — never re-divides tokens by time here, only formats the
// already-derived rate (the gateway times the window; the API client divides).
//
// Sentinels mirror formatTokens: null/undefined/NaN → "—" (NOT measured — a
// non-streaming response has no generation window, or it's a legacy record), kept
// DISTINCT from a measured 0 ("0 tok/s"). Negative inputs clamp to 0 (a rate is
// never < 0). Precision: one decimal below 100, whole numbers at/above — LLM
// generation rates run from ~1 to a few hundred tok/s, so this keeps ~3 sig figs
// without noise.
//
// `render` wraps the number with the localized unit (`$t('{value} tok/s', { value })`
// → zh `151 Token/秒`); the default keeps the plain English `tok/s` for non-UI callers.
export function formatTps(
  n: number | null | undefined,
  render: (value: string) => string = (value) => `${value} tok/s`,
): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  const v = Math.max(0, n);
  // Past four digits the number is compacted (30.3K) so it and its unit stay on one short line.
  if (v >= 10_000) {
    const k = v / 1000;
    return render(`${k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, '')}K`);
  }
  const s = v >= 100 ? String(Math.round(v)) : v.toFixed(1).replace(/\.0$/, '');
  return render(s);
}

// Coarse, magnitude-aware breakdown of a duration (in ms) — the SINGLE source of
// truth for "anything past 24h rolls up to days". Returns just the numbers +
// which bucket they fall in; callers map the bucket to their own phrasing/i18n
// key ("in {d}d {h}h" for token expiry, "resets in {d}d {h}h" for quota windows)
// so the unit stays legible at every scale.
//
// WHY this exists: token-expiry used to format raw h+m, so a weekly Codex window
// rendered "238h 22m" instead of "9d 22h". The quota-reset countdown already
// coarsened correctly; this lifts that one rule out so every duration label
// agrees on it. Kept i18n-free and side-effect-free (no `Date.now()`) so it is
// trivially unit-testable.
//
// Buckets, by descending magnitude:
//   • ≥ 24h → "dh": days + leftover whole hours (sub-hour minutes are dropped)
//   • ≥  1h → "hm": hours + minutes
//   • <  1h → "m":  minutes only
// Negative spans (already elapsed) clamp to zero.
export type DurationParts =
  | { readonly unit: 'dh'; readonly d: number; readonly h: number }
  | { readonly unit: 'hm'; readonly h: number; readonly m: number }
  | { readonly unit: 'm'; readonly m: number };

export function durationParts(ms: number): DurationParts {
  const left = Math.max(0, ms);
  const d = Math.floor(left / 86_400_000);
  if (d > 0) {
    return { unit: 'dh', d, h: Math.floor((left % 86_400_000) / 3_600_000) };
  }
  const h = Math.floor(left / 3_600_000);
  const m = Math.floor((left % 3_600_000) / 60_000);
  return h > 0 ? { unit: 'hm', h, m } : { unit: 'm', m };
}

// ---------------------------------------------------------------------------
// Date / time / number display — the ONLY place allowed to call Intl or
// `toLocale*String` (enforced by src/lib/no-raw-locale-format.test.ts).
//
// Every helper formats with the ACTIVE APP LOCALE (the one chosen in the
// LocaleSwitcher), NOT the browser default, in the browser's local timezone.
// Pass `$locale` from a component so the output re-renders on a language
// switch; omit it in plain TS and the current store value is read.
// ---------------------------------------------------------------------------

const INTL_TAGS: Record<string, string> = {
  en: 'en-US',
  'zh-hans': 'zh-CN',
  'zh-hant': 'zh-TW',
  ja: 'ja-JP',
  ko: 'ko-KR',
  es: 'es-ES',
  pt: 'pt-BR',
};

/** Map an app locale code (`zh-hans`) to an Intl BCP-47 tag (`zh-CN`). Unknown tags pass through. */
export function intlLocale(code?: string): string {
  const c = code ?? get(activeLocale);
  return INTL_TAGS[c.toLowerCase()] ?? c;
}

// English keeps its natural 12-hour AM/PM clock; every other locale reads 24h.
function clockOptions(tag: string): Intl.DateTimeFormatOptions {
  return tag.startsWith('en') ? { hour: 'numeric' } : { hour: '2-digit', hourCycle: 'h23' };
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function dtf(tag: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${tag}|${JSON.stringify(options)}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(tag, options);
    formatters.set(key, f);
  }
  return f;
}

export type DateInput = string | number | Date;

function toDate(v: DateInput): Date | null {
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export interface TimeFormatOptions {
  /** Show seconds (default true) — only applies to dates in the current year. */
  seconds?: boolean;
  /** Override "now" (tests) when deciding whether the year is shown. */
  now?: Date;
}

// Render a recorded timestamp in the viewer's local timezone and the active app
// locale, e.g. zh-hans `12月21日 11:47:48`, en `Dec 21, 11:47:48 AM`; a date in
// another year adds the year and drops the seconds (`2025年12月21日 11:47`).
// The gateway records UTC (ISO 8601, `…Z`). Empty input → "" so each caller
// supplies its own placeholder; a non-empty but unparseable string passes
// through unchanged rather than rendering "Invalid Date".
export function formatTimestamp(
  ts: DateInput,
  loc?: string,
  options: TimeFormatOptions = {},
): string {
  if (ts === '' || ts === null || ts === undefined) return '';
  const d = toDate(ts);
  if (!d) return String(ts);
  const tag = intlLocale(loc);
  const sameYear = d.getFullYear() === (options.now ?? new Date()).getFullYear();
  const fmt: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    ...clockOptions(tag),
    minute: '2-digit',
  };
  if (!sameYear) fmt.year = 'numeric';
  else if (options.seconds !== false) fmt.second = '2-digit';
  return dtf(tag, fmt).format(d);
}

// Date only (day buckets, reset dates): `12月21日`, other year `2025年12月21日`.
export function formatDate(v: DateInput, loc?: string, options: { now?: Date } = {}): string {
  const d = toDate(v);
  if (!d) return typeof v === 'string' ? v : '';
  const tag = intlLocale(loc);
  const sameYear = d.getFullYear() === (options.now ?? new Date()).getFullYear();
  return dtf(tag, {
    ...(sameYear ? {} : { year: 'numeric' }),
    month: 'short',
    day: 'numeric',
  }).format(d);
}

// Short clock time for hourly chart ticks: zh `11:00`, en `11:00 AM`.
export function formatClock(v: DateInput, loc?: string, timeZone?: string): string {
  const d = toDate(v);
  if (!d) return typeof v === 'string' ? v : '';
  const tag = intlLocale(loc);
  const fmt: Intl.DateTimeFormatOptions = { ...clockOptions(tag), minute: '2-digit' };
  if (timeZone) fmt.timeZone = timeZone;
  return dtf(tag, fmt).format(d);
}

// Day tick for daily chart axes: zh `12月21日`, en `Dec 21` (no year).
export function formatDayTick(v: DateInput, loc?: string, timeZone?: string): string {
  const d = toDate(v);
  if (!d) return typeof v === 'string' ? v : '';
  const fmt: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
  if (timeZone) fmt.timeZone = timeZone;
  return dtf(intlLocale(loc), fmt).format(d);
}

// Locale-aware number (thousands separators) for counts and limits.
export function formatNumber(n: number, loc?: string, options?: Intl.NumberFormatOptions): string {
  return n.toLocaleString(intlLocale(loc), options);
}

// The newest of several timestamps, as a natural local time; "—" when none is a date.
export function formatLatestTimestamp(timestamps: Array<string | null>, loc?: string): string {
  let latest = Number.NEGATIVE_INFINITY;
  for (const timestamp of timestamps) {
    if (timestamp === null) continue;
    const ms = Date.parse(timestamp);
    if (ms > latest) latest = ms;
  }
  return Number.isFinite(latest) ? formatTimestamp(new Date(latest).toISOString(), loc) : '—';
}
