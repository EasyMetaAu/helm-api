import { describe, expect, it } from 'vitest';
import { barWidth, quotaTone, shownWindows, wholePercent, type QuotaWindowRow } from './quota-bar';

const win = (key: string, used: number): QuotaWindowRow => ({
  key,
  label: key,
  used,
  resetText: '',
});

describe('quota bars show what is used', () => {
  it('fills with use: empty when untouched, full when gone', () => {
    expect(wholePercent(74.4)).toBe(74);
    expect(wholePercent(130)).toBe(100);
    expect(barWidth(74)).toBe(74);
    expect(barWidth(100)).toBe(100);
    expect(barWidth(0)).toBe(0);
    // A little use is still visible.
    expect(barWidth(0.4)).toBe(2);
  });

  it('turns warning at 75% used and danger at 90% used', () => {
    expect(quotaTone(50)).toBe('ok');
    expect(quotaTone(75)).toBe('warn');
    expect(quotaTone(90)).toBe('danger');
  });

  it('draws the two tightest windows in their own order and counts the rest', () => {
    const { shown, hidden } = shownWindows([
      win('a', 10),
      win('b', 80),
      win('c', 30),
      win('d', 95),
    ]);
    expect(shown.map((w) => w.key)).toEqual(['b', 'd']);
    expect(hidden.map((w) => w.key)).toEqual(['a', 'c']);
  });
});
