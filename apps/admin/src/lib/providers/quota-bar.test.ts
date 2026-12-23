import { describe, expect, it } from 'vitest';
import { barWidth, leftPercent, quotaTone, shownWindows, type QuotaWindowRow } from './quota-bar';

const win = (key: string, used: number): QuotaWindowRow => ({
  key,
  label: key,
  used,
  resetText: '',
});

describe('quota bars show what is left', () => {
  it('reads the remaining share and keeps a sliver at zero', () => {
    expect(leftPercent(74)).toBe(26);
    expect(leftPercent(130)).toBe(0);
    expect(barWidth(74)).toBe(26);
    expect(barWidth(100)).toBe(2);
  });

  it('turns warning at a quarter left and danger at a tenth left', () => {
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
