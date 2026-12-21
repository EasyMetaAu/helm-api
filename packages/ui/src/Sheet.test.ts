import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import SheetHarness from './test/SheetHarness.svelte';

describe('Sheet', () => {
  it('is a modal dialog with the given label and its content', () => {
    render(SheetHarness);
    const dialog = screen.getByRole('dialog', { name: 'More' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByRole('link', { name: 'API Keys' })).toBeInTheDocument();
  });

  it('closes on Escape', async () => {
    const user = userEvent.setup();
    render(SheetHarness);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes from the scrim and from the close button', async () => {
    const user = userEvent.setup();
    render(SheetHarness);
    await user.click(screen.getByTestId('sheet-scrim'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show sheet' }));
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('locks background scroll while open and restores it after', async () => {
    const user = userEvent.setup();
    render(SheetHarness);
    expect(document.body.style.overflow).toBe('hidden');
    await user.keyboard('{Escape}');
    expect(document.body.style.overflow).not.toBe('hidden');
  });
});
