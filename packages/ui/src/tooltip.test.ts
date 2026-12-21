import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import TooltipHarness from './test/TooltipHarness.svelte';

describe('tooltip action', () => {
  it('shows the label in the top layer on hover and hides it on leave', async () => {
    const user = userEvent.setup();
    render(TooltipHarness);
    await user.hover(screen.getByRole('link', { name: 'Providers' }));
    const tip = screen.getByRole('tooltip');
    expect(tip).toHaveTextContent('Providers');
    expect(tip.parentElement).toBe(document.body);
    expect(tip).toHaveAttribute('popover', 'manual');
    expect(screen.getByRole('link', { name: 'Providers' })).toHaveAttribute(
      'aria-describedby',
      tip.id,
    );
    await user.unhover(screen.getByRole('link', { name: 'Providers' }));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('also shows on keyboard focus and hides on blur', async () => {
    const user = userEvent.setup();
    render(TooltipHarness);
    await user.tab();
    expect(screen.getByRole('tooltip')).toHaveTextContent('Providers');
    await user.tab();
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('shows nothing for an empty label', async () => {
    const user = userEvent.setup();
    render(TooltipHarness, { text: '' });
    await user.hover(screen.getByRole('link', { name: 'Providers' }));
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('removes the tooltip when the element is destroyed while it is showing', async () => {
    const user = userEvent.setup();
    const { unmount } = render(TooltipHarness);
    await user.hover(screen.getByRole('link', { name: 'Providers' }));
    unmount();
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });
});
