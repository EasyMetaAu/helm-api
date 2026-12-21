import { describe, expect, it } from 'vitest';
import { resetInLabel } from './relative-time';

const NOW = Date.UTC(2026, 11, 21, 8, 0);
// A translator that records which key and values were asked for.
const t = (key: string, values?: Record<string, unknown>): string =>
  key.replace(/\{(\w+)\}/g, (_, name: string) => String(values?.[name]));

describe('resetInLabel', () => {
  it('uses days and hours past 24 hours', () => {
    expect(resetInLabel(NOW + (4 * 24 + 16) * 3_600_000, t, NOW)).toBe('resets in 4d 16h');
  });

  it('uses hours and minutes under a day', () => {
    expect(resetInLabel(NOW + (8 * 60 + 36) * 60_000, t, NOW)).toBe('resets in 8h 36m');
  });

  it('uses minutes under an hour', () => {
    expect(resetInLabel(NOW + 12 * 60_000, t, NOW)).toBe('resets in 12m');
  });

  it('is empty when unknown or already past', () => {
    expect(resetInLabel(null, t, NOW)).toBe('');
    expect(resetInLabel(NOW - 1, t, NOW)).toBe('');
  });
});
