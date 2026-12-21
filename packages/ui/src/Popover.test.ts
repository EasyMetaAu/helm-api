import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import PopoverHarness from './test/PopoverHarness.svelte';

const trigger = () => screen.getByRole('button', { name: 'Open menu' });

describe('Popover', () => {
  it('starts closed and wires the trigger with ARIA state', () => {
    render(PopoverHarness);
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    expect(trigger()).toHaveAttribute('aria-haspopup', 'dialog');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens on click into the top layer (a child of body) and labels the panel', async () => {
    const user = userEvent.setup();
    render(PopoverHarness);
    await user.click(trigger());
    const panel = screen.getByRole('dialog', { name: 'Account menu' });
    expect(panel.parentElement).toBe(document.body);
    expect(panel).toHaveAttribute('popover', 'manual');
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    expect(trigger()).toHaveAttribute('aria-controls', panel.id);
  });

  it('moves focus to the first control when opened', async () => {
    const user = userEvent.setup();
    render(PopoverHarness);
    await user.click(trigger());
    expect(screen.getByRole('button', { name: 'First item' })).toHaveFocus();
  });

  it('closes on Escape and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    render(PopoverHarness);
    await user.click(trigger());
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
  });

  it('closes on an outside press but stays open for a press inside', async () => {
    const user = userEvent.setup();
    render(PopoverHarness);
    await user.click(trigger());
    await user.click(screen.getByRole('button', { name: 'Second item' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Outside' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('toggles closed when the trigger is pressed again', async () => {
    const user = userEvent.setup();
    render(PopoverHarness);
    await user.click(trigger());
    await user.click(trigger());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes when keyboard focus tabs out of the panel', async () => {
    const user = userEvent.setup();
    render(PopoverHarness);
    await user.click(trigger());
    await user.tab();
    await user.tab();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
