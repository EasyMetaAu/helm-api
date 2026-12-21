import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import RowMenuHarness from './test/RowMenuHarness.svelte';

const trigger = () => screen.getByTestId('row-menu-trigger');

describe('RowMenu', () => {
  it('renders a labelled "⋯" trigger with the menu-trigger recipe and the given test id', () => {
    render(RowMenuHarness);
    expect(trigger()).toHaveAttribute('aria-label', 'More actions');
    expect(trigger()).toHaveClass('menu-trigger');
    expect(trigger()).toHaveTextContent('⋯');
    expect(screen.queryByTestId('row-menu-panel')).not.toBeInTheDocument();
  });

  it('opens the panel in the top layer with the panel test id and the items', async () => {
    const user = userEvent.setup();
    render(RowMenuHarness);
    await user.click(trigger());
    const dialog = screen.getByRole('dialog', { name: 'More actions' });
    expect(dialog.parentElement).toBe(document.body);
    expect(screen.getByTestId('row-menu-panel')).toContainElement(
      screen.getByRole('button', { name: 'Edit' }),
    );
  });

  it('closes after an item is chosen and puts focus back on the trigger', async () => {
    const user = userEvent.setup();
    const onpick = vi.fn();
    render(RowMenuHarness, { onpick });
    await user.click(trigger());
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onpick).toHaveBeenCalledWith('delete');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
  });

  it('moves focus into the panel on open and closes on Escape', async () => {
    const user = userEvent.setup();
    render(RowMenuHarness);
    await user.click(trigger());
    expect(screen.getByRole('button', { name: 'Edit' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
  });

  it('stays closed while disabled', async () => {
    const user = userEvent.setup();
    render(RowMenuHarness, { disabled: true });
    expect(trigger()).toBeDisabled();
    await user.click(trigger());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
