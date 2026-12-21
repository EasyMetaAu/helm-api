// Calendar-day helpers for <DateRangePicker>. A "day key" is a local calendar day as
// `YYYY-MM-DD` (what the apps already keep in the URL as `start` / `end`). All arithmetic
// goes through UTC midnights so daylight-saving shifts can never skip or repeat a day.

export type Day = { year: number; month: number; day: number };

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

export function dayKey({ year, month, day }: Day): string {
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

export function parseDay(key: string): Day | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function fromUtc(ms: number): string {
  const d = new Date(ms);
  return dayKey({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() });
}

export function addDays(key: string, days: number): string {
  const d = parseDay(key);
  if (!d) return key;
  return fromUtc(Date.UTC(d.year, d.month - 1, d.day + days));
}

/** Step whole months, clamping the day (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(key: string, months: number): string {
  const d = parseDay(key);
  if (!d) return key;
  const target = d.year * 12 + (d.month - 1) + months;
  const year = Math.floor(target / 12);
  const month = (((target % 12) + 12) % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return dayKey({ year, month, day: Math.min(d.day, last) });
}

export function compareDay(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0; // zero-padded keys sort lexicographically
}

/** ISO weekday (1 = Monday … 7 = Sunday) of a day key. */
function isoWeekday(key: string): number {
  const d = parseDay(key);
  if (!d) return 1;
  return ((new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay() + 6) % 7) + 1;
}

/** Whole weeks covering a month, as day keys (leading/trailing days belong to neighbours). */
export function monthGrid(year: number, month: number, weekStart: number): string[][] {
  const first = dayKey({ year, month, day: 1 });
  const lead = (isoWeekday(first) - weekStart + 7) % 7;
  const last = fromUtc(Date.UTC(year, month, 0));
  const total = lead + parseDay(last)!.day;
  const weeks = Math.ceil(total / 7);
  const start = addDays(first, -lead);
  return Array.from({ length: weeks }, (_, w) =>
    Array.from({ length: 7 }, (_, i) => addDays(start, w * 7 + i)),
  );
}

/** Locale's first weekday as ISO number (1 Monday … 7 Sunday); Monday when unknown. */
export function localeWeekStart(locale: string): number {
  try {
    const info = new Intl.Locale(locale) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    return info.getWeekInfo?.().firstDay ?? info.weekInfo?.firstDay ?? 1;
  } catch {
    return 1;
  }
}

export function weekdayLabels(locale: string, weekStart: number): string[] {
  const fmt = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
  // 2024-01-01 is a Monday.
  return Array.from({ length: 7 }, (_, i) =>
    fmt.format(new Date(Date.UTC(2024, 0, 1 + ((weekStart - 1 + i) % 7)))),
  );
}

export function monthLabel(locale: string, year: number, month: number): string {
  return new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, 1)));
}

/** Natural short date: "Dec 1" / "12月1日"; the year appears only when it is not this year. */
export function formatDay(key: string, locale: string, nowMs: number = Date.now()): string {
  const d = parseDay(key);
  if (!d) return key;
  const showYear = d.year !== new Date(nowMs).getFullYear();
  return new Intl.DateTimeFormat(locale, {
    ...(showYear ? { year: 'numeric' as const } : {}),
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(d.year, d.month - 1, d.day)));
}

export type RangeDraft = { start: string; end: string; next: 'start' | 'end' };

/** One calendar click applied to the draft range. */
export function pickDay(draft: RangeDraft, day: string): RangeDraft {
  // Picking a start always begins a fresh range; the end is chosen next.
  if (draft.next === 'start') return { start: day, end: '', next: 'end' };
  if (!draft.start) return { start: day, end: '', next: 'end' };
  return compareDay(day, draft.start) < 0
    ? { start: day, end: draft.start, next: 'start' }
    : { start: draft.start, end: day, next: 'start' };
}

/** Today's local calendar day. */
export function todayKey(nowMs: number = Date.now()): string {
  const d = new Date(nowMs);
  return dayKey({ year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() });
}

/** A local date-time value as `datetime-local` writes it: `YYYY-MM-DDTHH:mm`. */
export function parseDateTime(value: string): { day: string; hour: number; minute: number } | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m || !parseDay(m[1] as string)) return null;
  const hour = Number(m[2]);
  const minute = Number(m[3]);
  if (hour > 23 || minute > 59) return null;
  return { day: m[1] as string, hour, minute };
}

/** Join a day and a time into `YYYY-MM-DDTHH:mm`, clamping the time into range. */
export function splitDateTime(day: string, hour: number, minute: number): string {
  const clamp = (n: number, max: number) => String(Math.min(max, Math.max(0, Math.trunc(n) || 0)));
  return `${day}T${clamp(hour, 23).padStart(2, '0')}:${clamp(minute, 59).padStart(2, '0')}`;
}

/** Natural local date + time: "Nov 9, 7:05 AM" / "11月9日 07:05"; year only when not this year. */
export function formatDateTime(value: string, locale: string, nowMs: number = Date.now()): string {
  const parts = parseDateTime(value);
  const d = parts && parseDay(parts.day);
  if (!parts || !d) return value;
  return new Intl.DateTimeFormat(locale, {
    ...(d.year !== new Date(nowMs).getFullYear() ? { year: 'numeric' as const } : {}),
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(d.year, d.month - 1, d.day, parts.hour, parts.minute));
}
