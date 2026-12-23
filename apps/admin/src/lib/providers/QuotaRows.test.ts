import { render, screen, within } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import QuotaRows from './QuotaRows.svelte';

const windows = [
  { key: 'a/7d', label: '7d', used: 82, resetText: 'resets in 5h 56m' },
  { key: 'a/7d-fable', label: '7d · Fable', used: 0, resetText: '' },
  { key: 'a/5h', label: '5h', used: 96, resetText: 'resets in 1h 2m' },
  { key: 'a/weekly', label: 'Weekly', used: 40, resetText: 'resets in 3d 0h' },
];

describe('QuotaRows', () => {
  it('draws one flat row per window: label, bar, what is left, and when it resets', () => {
    render(QuotaRows, { windows });
    const rows = screen.getAllByTestId('account-quota-row');
    expect(rows).toHaveLength(4);
    const first = within(rows[0]!);
    expect(first.getByText('7d')).toBeInTheDocument();
    expect(first.getByText('18% left')).toBeInTheDocument();
    expect(first.getByText('resets in 5h 56m')).toBeInTheDocument();
    const bar = first.getByRole('progressbar', { name: '7d' });
    // One number and one bar: the bar's value is what is left, like the text beside it.
    expect(bar).toHaveAttribute('aria-valuenow', '18');
    expect(bar).toHaveAttribute('aria-valuetext', '18% left');
  });

  it('leaves the reset out when it is unknown and still shows what is left', () => {
    render(QuotaRows, { windows });
    const row = within(screen.getAllByTestId('account-quota-row')[1]!);
    expect(row.getByText('100% left')).toBeInTheDocument();
    expect(row.queryByText(/resets in/)).toBeNull();
  });

  it('colours a bar only when the window is running low, and stays plain otherwise', () => {
    render(QuotaRows, { windows });
    const bars = screen
      .getAllByRole('progressbar')
      .map((bar) => bar.querySelector('.progress-bar') as HTMLElement);
    // 82% used: warning, 0% and 40%: plain, 96%: danger.
    expect(bars.map((bar) => bar.dataset.tone)).toEqual(['warn', 'ok', 'danger', 'ok']);
    expect(bars[0]!.className).toContain('bg-warning');
    expect(bars[2]!.className).toContain('bg-danger');
    for (const index of [1, 3]) {
      expect(bars[index]!.className).not.toMatch(/bg-(warning|danger|indigo)/);
    }
  });

  it('sizes each bar to the share that is left, with a thin sliver when nothing is', () => {
    render(QuotaRows, {
      windows: [...windows, { key: 'a/gone', label: 'Gone', used: 100, resetText: '' }],
    });
    const bars = screen
      .getAllByRole('progressbar')
      .map((bar) => bar.querySelector('.progress-bar') as HTMLElement);
    expect(bars[0]!.style.width).toBe('18%');
    expect(bars[1]!.style.width).toBe('100%');
    expect(bars[4]!.style.width).toBe('2%');
  });
});
