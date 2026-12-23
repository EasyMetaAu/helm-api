import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import ModalHarness from './test/ModalHarness.svelte';
import ModalStackHarness from './test/ModalStackHarness.svelte';

describe('Modal', () => {
  it('is a modal dialog with the given label and an injected scrim label', () => {
    render(ModalHarness);
    const dialog = screen.getByRole('dialog', { name: 'Replay' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByTestId('modal-scrim')).toHaveAttribute('aria-label', 'Close dialog');
  });

  it('keeps the header and footer fixed and gives the body the one scroll area', () => {
    render(ModalHarness);
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toContain('overflow-hidden');
    expect(screen.getByTestId('modal-header')).toHaveTextContent('Title');
    expect(screen.getByTestId('modal-footer')).toHaveTextContent('Send');
    const body = screen.getByTestId('modal-body');
    expect(body.className).toContain('overflow-y-auto');
    expect(body).toHaveTextContent('Body text');
  });

  it('renders plain children when there is no header or footer', () => {
    render(ModalHarness, { fixed: false });
    expect(screen.queryByTestId('modal-body')).not.toBeInTheDocument();
    expect(screen.getByText('Body text')).toBeInTheDocument();
  });

  it('closes on Escape and from the scrim, unless it must be acknowledged', async () => {
    const user = userEvent.setup();
    render(ModalHarness);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Show modal' }));
    await user.click(screen.getByTestId('modal-scrim'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('ignores Escape and has no scrim when not dismissible', async () => {
    const user = userEvent.setup();
    render(ModalHarness, { dismissible: false });
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByTestId('modal-scrim')).not.toBeInTheDocument();
  });

  it('closes only the top dialog on Escape when one dialog stands on another', async () => {
    const user = userEvent.setup();
    render(ModalStackHarness);
    await user.click(screen.getByRole('button', { name: 'Open outer' }));
    await user.click(screen.getByRole('button', { name: 'Open inner' }));
    expect(screen.getAllByRole('dialog')).toHaveLength(2);
    await user.keyboard('{Escape}');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: 'Outer' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('puts focus back on what opened it when it closes', async () => {
    const user = userEvent.setup();
    render(ModalStackHarness);
    const opener = screen.getByRole('button', { name: 'Open outer' });
    await user.click(opener);
    expect(screen.getByRole('dialog', { name: 'Outer' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(opener).toHaveFocus();
  });
});
