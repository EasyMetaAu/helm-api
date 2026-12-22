import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import SegmentedHarness from './test/SegmentedHarness.svelte';

describe('Segmented', () => {
  it('is a radiogroup with the current option checked', () => {
    render(SegmentedHarness, { initial: 'ok' });
    expect(screen.getByRole('radiogroup', { name: 'Result' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'OK' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'All' })).toHaveAttribute('aria-checked', 'false');
  });

  it('writes the chosen value back through bind:value, including the empty "all" value', async () => {
    const user = userEvent.setup();
    render(SegmentedHarness, { initial: 'ok' });
    await user.click(screen.getByRole('radio', { name: 'Failed' }));
    expect(screen.getByTestId('bound')).toHaveTextContent('error');
    await user.click(screen.getByTestId('seg-all'));
    expect(screen.getByTestId('bound')).toHaveTextContent('all');
  });

  it('slides one white thumb behind the checked option (measured, not per-item)', async () => {
    const user = userEvent.setup();
    // jsdom has no layout: give each radio a width and a left edge by its index.
    const widths: Record<string, number> = { All: 40, OK: 50, Failed: 70 };
    const lefts: Record<string, number> = { All: 2, OK: 42, Failed: 92 };
    const offsetLeft = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetLeft');
    const offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth');
    Object.defineProperty(HTMLElement.prototype, 'offsetLeft', {
      configurable: true,
      get(this: HTMLElement) {
        return lefts[this.textContent?.trim() ?? ''] ?? 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return widths[this.textContent?.trim() ?? ''] ?? 0;
      },
    });
    try {
      render(SegmentedHarness, { initial: 'ok' });
      const group = screen.getByRole('radiogroup', { name: 'Result' });
      const thumbs = group.querySelectorAll('[data-segmented-thumb]');
      expect(thumbs).toHaveLength(1);
      const thumb = thumbs[0] as HTMLElement;
      expect(thumb).toHaveAttribute('aria-hidden', 'true');
      await vi.waitFor(() => expect(thumb.style.getPropertyValue('--thumb-x')).toBe('42px'));
      expect(thumb.style.getPropertyValue('--thumb-w')).toBe('50px');
      await user.click(screen.getByRole('radio', { name: 'Failed' }));
      await vi.waitFor(() => expect(thumb.style.getPropertyValue('--thumb-x')).toBe('92px'));
      expect(thumb.style.getPropertyValue('--thumb-w')).toBe('70px');
    } finally {
      if (offsetLeft) Object.defineProperty(HTMLElement.prototype, 'offsetLeft', offsetLeft);
      if (offsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', offsetWidth);
    }
  });

  it('draws no thumb when nothing is checked', () => {
    render(SegmentedHarness, { initial: 'nope' });
    const thumb = screen
      .getByRole('radiogroup', { name: 'Result' })
      .querySelector('[data-segmented-thumb]');
    expect(thumb).toHaveAttribute('data-hidden', 'true');
  });

  it('moves between options with the arrow keys (roving tabindex)', async () => {
    const user = userEvent.setup();
    render(SegmentedHarness, { initial: '' });
    const all = screen.getByRole('radio', { name: 'All' });
    expect(all).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('radio', { name: 'OK' })).toHaveAttribute('tabindex', '-1');
    all.focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByTestId('bound')).toHaveTextContent('ok');
    expect(screen.getByRole('radio', { name: 'OK' })).toHaveFocus();
    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(screen.getByRole('radio', { name: 'Failed' })).toHaveFocus();
  });
});
