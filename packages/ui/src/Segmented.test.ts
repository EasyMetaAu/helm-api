import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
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
