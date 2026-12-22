import { writable } from 'svelte/store';
import { describe, expect, it } from 'vitest';
import { bindUiEnv } from './env.js';
import {
  durationParts,
  formatBytes,
  formatClock,
  formatCount,
  formatDate,
  formatDayTick,
  formatDurationMs,
  formatLatestTimestamp,
  formatNumber,
  formatTimestamp,
  formatTokens,
  formatTps,
  formatUsd,
  formatUsdFixed,
  shortRequestId,
  shortSessionLabel,
} from './format.js';

describe('formatBytes — request body size', () => {
  it('uses binary B, KB, and MB thresholds and preserves unknown values', () => {
    expect(formatBytes(null)).toBe('—');
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1_572_864)).toBe('1.5 MB');
  });
});

describe('formatDurationMs — compact duration', () => {
  it('keeps sub-second durations in milliseconds', () => {
    expect(formatDurationMs(0)).toBe('0ms');
    expect(formatDurationMs(999)).toBe('999ms');
  });

  it('uses seconds from one second and trims trailing zeroes', () => {
    expect(formatDurationMs(1000)).toBe('1s');
    expect(formatDurationMs(6911)).toBe('6.9s');
    expect(formatDurationMs(59_999)).toBe('60s');
  });

  it('uses minutes from one minute', () => {
    expect(formatDurationMs(60_000)).toBe('1min');
    expect(formatDurationMs(90_000)).toBe('1.5min');
  });
});

describe('formatTokens — compact token counts for the dashboard', () => {
  it('renders not-measured (null/undefined/NaN) as an em dash', () => {
    expect(formatTokens(null)).toBe('—');
    expect(formatTokens(undefined)).toBe('—');
    expect(formatTokens(Number.NaN)).toBe('—');
  });

  it('shows a measured zero as "0" (distinct from not-measured)', () => {
    expect(formatTokens(0)).toBe('0');
  });

  it('shows raw integers under 1000', () => {
    expect(formatTokens(1)).toBe('1');
    expect(formatTokens(999)).toBe('999');
    expect(formatTokens(42.6)).toBe('43');
  });

  it('abbreviates thousands/millions/billions to ~3 significant figures', () => {
    expect(formatTokens(1000)).toBe('1K');
    expect(formatTokens(1234)).toBe('1.2K');
    expect(formatTokens(34_500)).toBe('34.5K');
    expect(formatTokens(345_000)).toBe('345K');
    expect(formatTokens(1_234_567)).toBe('1.2M');
    expect(formatTokens(2_000_000_000)).toBe('2B');
  });

  it('clamps a negative count to 0', () => {
    expect(formatTokens(-5)).toBe('0');
  });
});

describe('formatCount — compact generic counts (requests, errors)', () => {
  it('shares the token abbreviation rules: K/M/B at ~3 significant figures', () => {
    expect(formatCount(42)).toBe('42');
    expect(formatCount(50_000)).toBe('50K');
    expect(formatCount(2_000_000)).toBe('2M');
    expect(formatCount(null)).toBe('—');
  });
});

describe('formatUsd — adaptive USD precision', () => {
  it('renders not-measured (null/undefined/NaN) as an em dash', () => {
    expect(formatUsd(null)).toBe('—');
    expect(formatUsd(undefined)).toBe('—');
    expect(formatUsd(Number.NaN)).toBe('—');
  });

  it('renders a measured zero as $0.00 (distinct from not-measured)', () => {
    expect(formatUsd(0)).toBe('$0.00');
  });

  it('keeps 2 decimals for whole-dollar magnitudes', () => {
    expect(formatUsd(12.5)).toBe('$12.50');
    expect(formatUsd(1)).toBe('$1.00');
    expect(formatUsd(329.4321)).toBe('$329.43');
  });

  it('shows tiny sub-cent costs at ~3 significant figures instead of $0.0000', () => {
    // The bug: these all rendered $0.0000 under toFixed(4).
    expect(formatUsd(0.00002436)).toBe('$0.0000244');
    expect(formatUsd(0.0000034)).toBe('$0.0000034');
    expect(formatUsd(0.0347)).toBe('$0.0347');
  });

  it('trims trailing zeros but always keeps at least 2 decimals', () => {
    expect(formatUsd(0.5)).toBe('$0.50');
    expect(formatUsd(0.87)).toBe('$0.87');
    expect(formatUsd(0.001)).toBe('$0.001');
  });

  it('never collapses a visible small non-zero cost to $0.00', () => {
    expect(formatUsd(0.0000244)).not.toBe('$0.00');
    expect(formatUsd(0.0000244)).not.toBe('$0.0000');
  });
});

const H = 3_600_000;
const M = 60_000;
const D = 86_400_000;

describe('durationParts — coarsen a span by magnitude (>24h rolls up to days)', () => {
  it('under an hour: minutes only', () => {
    expect(durationParts(10 * M)).toEqual({ unit: 'm', m: 10 });
    expect(durationParts(0)).toEqual({ unit: 'm', m: 0 });
    expect(durationParts(59 * M + 59_000)).toEqual({ unit: 'm', m: 59 });
  });

  it('one hour up to a day: hours + minutes', () => {
    expect(durationParts(H)).toEqual({ unit: 'hm', h: 1, m: 0 });
    expect(durationParts(6 * H + 21 * M)).toEqual({ unit: 'hm', h: 6, m: 21 });
    expect(durationParts(23 * H + 59 * M)).toEqual({ unit: 'hm', h: 23, m: 59 });
  });

  it('exactly 24h rolls up to days', () => {
    expect(durationParts(D)).toEqual({ unit: 'dh', d: 1, h: 0 });
  });

  it('the bug: 238h 22m must read as days, not raw hours', () => {
    // Screenshot regression: a Codex weekly window showed "238 小时 22 分钟后".
    expect(durationParts(238 * H + 22 * M)).toEqual({ unit: 'dh', d: 9, h: 22 });
  });

  it('drops sub-hour minutes once we are in the days bucket', () => {
    // A days-scale span only carries days + hours, never trailing minutes.
    expect(durationParts(4 * D + 14 * H + 37 * M)).toEqual({ unit: 'dh', d: 4, h: 14 });
  });

  it('clamps negative spans to zero (already elapsed)', () => {
    expect(durationParts(-5000)).toEqual({ unit: 'm', m: 0 });
  });
});

// Time display uses the ACTIVE APP LOCALE (not the browser default) in the
// browser-local timezone. The test runner pins TZ so the strings are stable.
const NOW = new Date(2026, 11, 21, 12, 0, 0); // local Dec 21 2026
const local = (y: number, mo: number, d: number, h: number, mi: number, s = 0) =>
  new Date(y, mo - 1, d, h, mi, s).toISOString();

describe('formatTimestamp — natural local time per app locale', () => {
  it('zh-hans: month/day + 24h clock with seconds, same year', () => {
    expect(formatTimestamp(local(2026, 12, 21, 11, 47, 48), 'zh-hans', { now: NOW })).toBe(
      '12月21日 11:47:48',
    );
  });

  it('zh-hans: 4 pm is 16:00, never 04:00 PM', () => {
    expect(formatTimestamp(local(2026, 12, 21, 16, 0, 0), 'zh-hans', { now: NOW })).toBe(
      '12月21日 16:00:00',
    );
  });

  it('en keeps its natural AM/PM clock', () => {
    expect(formatTimestamp(local(2026, 12, 21, 11, 47, 48), 'en', { now: NOW })).toBe(
      'Dec 21, 11:47:48 AM',
    );
  });

  it('ja uses month/day and a 24h clock', () => {
    expect(formatTimestamp(local(2026, 12, 21, 11, 47, 48), 'ja', { now: NOW })).toBe(
      '12月21日 11:47:48',
    );
  });

  it('a different year adds the year and drops the seconds', () => {
    expect(formatTimestamp(local(2025, 12, 21, 11, 47, 48), 'zh-hans', { now: NOW })).toBe(
      '2025年12月21日 11:47',
    );
    expect(formatTimestamp(local(2025, 12, 21, 11, 47, 48), 'en', { now: NOW })).toBe(
      'Dec 21, 2025, 11:47 AM',
    );
  });

  it('seconds can be switched off', () => {
    expect(
      formatTimestamp(local(2026, 12, 21, 11, 47, 48), 'zh-hans', { now: NOW, seconds: false }),
    ).toBe('12月21日 11:47');
  });

  it('midnight reads 00:00, not 24:00', () => {
    expect(
      formatTimestamp(local(2026, 12, 21, 0, 0, 0), 'zh-hans', { now: NOW, seconds: false }),
    ).toBe('12月21日 00:00');
  });

  it('never surfaces the raw ISO string or the US numeric format', () => {
    const iso = '2026-06-07T02:27:19.748Z';
    const out = formatTimestamp(iso, 'zh-hans');
    expect(out).not.toBe(iso);
    expect(out).not.toMatch(/AM|PM|\d+\/\d+\/\d+/);
  });

  it('returns empty string for empty input (caller supplies the placeholder)', () => {
    expect(formatTimestamp('')).toBe('');
  });

  it('passes a non-empty but unparseable value through unchanged', () => {
    expect(formatTimestamp('not-a-date')).toBe('not-a-date');
  });

  it('defaults to the active app locale store, not the browser locale', () => {
    const appLocale = writable('zh-hans');
    const unbind = bindUiEnv({ t: writable((key: string) => key), locale: appLocale });
    try {
      expect(formatTimestamp(local(2026, 12, 21, 11, 47, 48), undefined, { now: NOW })).toBe(
        '12月21日 11:47:48',
      );
    } finally {
      unbind();
    }
  });
});

describe('formatDate / formatClock / formatDayTick', () => {
  it('formatDate: month/day this year, year when another year', () => {
    const d = new Date(2026, 11, 21, 9, 0, 0);
    expect(formatDate(d, 'zh-hans', { now: NOW })).toBe('12月21日');
    expect(formatDate(new Date(2025, 11, 21), 'zh-hans', { now: NOW })).toBe('2025年12月21日');
    expect(formatDate(d, 'en', { now: NOW })).toBe('Dec 21');
  });

  it('formatClock: zh 24h hh:mm, en AM/PM', () => {
    const d = new Date(2026, 11, 21, 11, 0, 0);
    expect(formatClock(d, 'zh-hans')).toBe('11:00');
    expect(formatClock(new Date(2026, 11, 21, 0, 0, 0), 'zh-hans')).toBe('00:00');
    expect(formatClock(d, 'en')).toBe('11:00 AM');
  });

  it('formatDayTick: zh 12月21日, en Dec 21, honours an explicit timezone', () => {
    const d = new Date(Date.UTC(2026, 11, 21, 23, 0, 0));
    expect(formatDayTick(d, 'zh-hans', 'UTC')).toBe('12月21日');
    expect(formatDayTick(d, 'en', 'UTC')).toBe('Dec 21');
  });

  it('formatNumber groups digits per active locale', () => {
    expect(formatNumber(1234567, 'en')).toBe('1,234,567');
    expect(formatNumber(1234567, 'zh-hans')).toBe('1,234,567');
  });
});

// formatTps — true generation throughput (tokens/sec) for the dashboard card,
// request-list column, and detail card. Mirrors formatTokens' sentinels: a
// not-measured value (null/undefined/NaN — non-streaming or legacy) is an em dash,
// kept DISTINCT from a measured 0. Precision: one decimal under 100, whole numbers
// above (LLM generation rates span ~1 to a few hundred tok/s).
describe('formatTps — tokens per second', () => {
  it('renders not-measured (null/undefined/NaN) as an em dash', () => {
    expect(formatTps(null)).toBe('—');
    expect(formatTps(undefined)).toBe('—');
    expect(formatTps(Number.NaN)).toBe('—');
  });

  it('shows a measured zero distinctly from not-measured', () => {
    expect(formatTps(0)).toBe('0 tok/s');
  });

  it('keeps one decimal under 100 and rounds to whole numbers at/above', () => {
    expect(formatTps(48.27)).toBe('48.3 tok/s');
    expect(formatTps(7)).toBe('7 tok/s');
    expect(formatTps(200)).toBe('200 tok/s');
    expect(formatTps(215.6)).toBe('216 tok/s');
  });

  it('compacts a very large value so the number and its unit stay short', () => {
    expect(formatTps(9999)).toBe('9999 tok/s');
    expect(formatTps(30250)).toBe('30.3K tok/s');
    expect(formatTps(125_000)).toBe('125K tok/s');
  });

  it('trims a trailing .0 and clamps a negative to 0', () => {
    expect(formatTps(50.0)).toBe('50 tok/s');
    expect(formatTps(-3)).toBe('0 tok/s');
  });
});

describe('formatUsdFixed — one cost format for a list column', () => {
  it('uses 4 decimals under $1 so every row has the same width', () => {
    expect(formatUsdFixed(0.058)).toBe('$0.0580');
    expect(formatUsdFixed(0.0859)).toBe('$0.0859');
    expect(formatUsdFixed(0.0047)).toBe('$0.0047');
  });

  it('uses 2 decimals from $1 up', () => {
    expect(formatUsdFixed(1)).toBe('$1.00');
    expect(formatUsdFixed(12.3456)).toBe('$12.35');
  });

  it('never shows a real cost as free: tiny costs read "<$0.0001"', () => {
    expect(formatUsdFixed(0.0000244)).toBe('<$0.0001');
  });

  it('keeps unknown (—) apart from a measured zero ($0.00)', () => {
    expect(formatUsdFixed(null)).toBe('—');
    expect(formatUsdFixed(undefined)).toBe('—');
    expect(formatUsdFixed(0)).toBe('$0.00');
  });
});

describe('shortRequestId — head…tail, never a trailing ellipsis', () => {
  it('keeps the first 8 and last 4 characters of a long id', () => {
    expect(shortRequestId('01a29874-b469-74d1-a38e-1f0c5d2b8f3c')).toBe('01a29874…8f3c');
  });

  it('leaves a short id whole, with no ellipsis at all', () => {
    expect(shortRequestId('req_1')).toBe('req_1');
    expect(shortRequestId('12345678abcd')).toBe('12345678abcd');
  });

  it('never ends with an ellipsis, and is empty for no id', () => {
    expect(shortRequestId('01a29874-b469-74d1-a38e-1f0c5d2b8f3c').endsWith('…')).toBe(false);
    expect(shortRequestId(null)).toBe('');
  });
});

describe('shortSessionLabel — ids shorten, human labels stay', () => {
  it('shortens an id-like label as head…tail', () => {
    expect(shortSessionLabel('01a29954-6ea6-79e0-acec-3b1f0c9d2e44')).toBe('01a29954…2e44');
  });

  it('shortens the full ref when the label was already clipped by the gateway', () => {
    expect(
      shortSessionLabel('01a29954-6ea6-79e0-acec-…', '01a29954-6ea6-79e0-acec-3b1f0c9d2e44'),
    ).toBe('01a29954…2e44');
  });

  it('falls back to the ref when there is no label', () => {
    expect(shortSessionLabel(null, '01a29954-6ea6-79e0-acec-3b1f0c9d2e44')).toBe('01a29954…2e44');
  });

  it('keeps a label with spaces as it is', () => {
    expect(shortSessionLabel('Support case 42 for Acme')).toBe('Support case 42 for Acme');
  });

  it('is empty for no label', () => {
    expect(shortSessionLabel(undefined)).toBe('');
  });
});

describe('formatLatestTimestamp — the newest of several times', () => {
  it('shows the newest instant in local time and a dash when nothing is a date', () => {
    expect(
      formatLatestTimestamp([
        '2026-11-28T23:30:00+02:00',
        null,
        '2026-11-28T22:00:00Z',
        '2026-11-27T21:00:00Z',
      ]),
    ).toBe(formatTimestamp('2026-11-28T22:00:00Z'));
    expect(formatLatestTimestamp([null, null])).toBe('—');
  });
});
