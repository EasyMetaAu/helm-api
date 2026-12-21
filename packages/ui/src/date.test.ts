import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  compareDay,
  formatDateTime,
  formatDay,
  monthGrid,
  parseDay,
  parseDateTime,
  pickDay,
  splitDateTime,
  weekdayLabels,
} from './date.js';

describe('parseDay', () => {
  it('accepts real calendar days only', () => {
    expect(parseDay('2026-12-21')).toEqual({ year: 2026, month: 12, day: 21 });
    expect(parseDay('2026-02-29')).toBeNull();
    expect(parseDay('2026-13-01')).toBeNull();
    expect(parseDay('12/21/2026')).toBeNull();
    expect(parseDay('')).toBeNull();
  });
});

describe('day arithmetic', () => {
  it('moves across month and year boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-12-21', 7)).toBe('2026-12-28');
  });
  it('clamps the day when stepping months', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-01-15', -1)).toBe('2025-12-15');
    expect(addMonths('2026-12-21', 1)).toBe('2027-01-21');
  });
  it('compares day keys', () => {
    expect(compareDay('2026-01-01', '2026-01-02')).toBeLessThan(0);
    expect(compareDay('2026-01-02', '2026-01-02')).toBe(0);
  });
});

describe('monthGrid', () => {
  it('builds full weeks starting on the requested weekday', () => {
    const monday = monthGrid(2026, 12, 1); // 1 Dec 2026 is a Tuesday
    expect(monday[0]![0]).toBe('2026-11-30');
    expect(monday[0]![1]).toBe('2026-12-01');
    expect(monday.every((week) => week.length === 7)).toBe(true);
    expect(monday.at(-1)!.at(-1)).toBe('2027-01-03');

    const sunday = monthGrid(2026, 12, 7);
    expect(sunday[0]![0]).toBe('2026-11-29');
  });
});

describe('labels', () => {
  it('lists weekday labels starting on the week start', () => {
    expect(weekdayLabels('en', 1)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(weekdayLabels('en', 7)[0]).toBe('Sun');
  });
  it('formats a day naturally, dropping the current year', () => {
    const now = Date.UTC(2026, 11, 21, 12);
    expect(formatDay('2026-12-01', 'en', now)).toBe('Dec 1');
    expect(formatDay('2025-12-01', 'en', now)).toBe('Dec 1, 2025');
    expect(formatDay('2026-12-01', 'zh-CN', now)).toBe('12月1日');
    expect(formatDay('2025-12-01', 'zh-CN', now)).toBe('2025年12月1日');
    expect(formatDay('garbage', 'en', now)).toBe('garbage');
  });
});

describe('pickDay (range selection)', () => {
  it('first click sets the start, second sets the end', () => {
    let state = { start: '', end: '', next: 'start' as const } as ReturnType<typeof pickDay>;
    state = pickDay(state, '2026-12-03');
    expect(state).toEqual({ start: '2026-12-03', end: '', next: 'end' });
    state = pickDay(state, '2026-12-09');
    expect(state).toEqual({ start: '2026-12-03', end: '2026-12-09', next: 'start' });
  });
  it('swaps when the second click is earlier than the start', () => {
    const state = pickDay({ start: '2026-12-10', end: '', next: 'end' }, '2026-12-02');
    expect(state).toEqual({ start: '2026-12-02', end: '2026-12-10', next: 'start' });
  });
  it('picking a start always begins a fresh range', () => {
    const state = pickDay({ start: '2026-12-01', end: '2026-12-05', next: 'start' }, '2026-12-03');
    expect(state).toEqual({ start: '2026-12-03', end: '', next: 'end' });
  });
  it('editing only the end keeps the start', () => {
    const state = pickDay({ start: '2026-12-01', end: '2026-12-05', next: 'end' }, '2026-12-09');
    expect(state).toEqual({ start: '2026-12-01', end: '2026-12-09', next: 'start' });
  });
  it('a single day is a valid range', () => {
    const state = pickDay({ start: '2026-12-04', end: '', next: 'end' }, '2026-12-04');
    expect(state).toEqual({ start: '2026-12-04', end: '2026-12-04', next: 'start' });
  });
});

describe('local date-time values (YYYY-MM-DDTHH:mm)', () => {
  it('parses and rejects', () => {
    expect(parseDateTime('2026-11-09T07:05')).toEqual({ day: '2026-11-09', hour: 7, minute: 5 });
    expect(parseDateTime('2026-11-09T24:00')).toBeNull();
    expect(parseDateTime('2026-11-09T10:60')).toBeNull();
    expect(parseDateTime('2026-11-09')).toBeNull();
    expect(parseDateTime('')).toBeNull();
  });

  it('splits into a day plus clamped, zero-padded time parts', () => {
    expect(splitDateTime('2026-11-09', 7, 5)).toBe('2026-11-09T07:05');
    expect(splitDateTime('2026-11-09', 30, -4)).toBe('2026-11-09T23:00');
  });

  it('formats in natural local form, with the year only when it is not this year', () => {
    const now = Date.UTC(2026, 11, 21);
    expect(formatDateTime('2026-11-09T07:05', 'en', now)).toBe('Nov 9, 7:05 AM');
    expect(formatDateTime('2025-11-09T19:30', 'en', now)).toBe('Nov 9, 2025, 7:30 PM');
    expect(formatDateTime('bad', 'en', now)).toBe('bad');
  });
});
