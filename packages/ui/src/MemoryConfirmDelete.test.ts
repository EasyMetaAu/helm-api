import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import MemoryConfirmDelete from './MemoryConfirmDelete.svelte';

const labels = { cancel: 'Cancel', confirm: 'Delete', close: 'Close dialog' };

describe('MemoryConfirmDelete', () => {
  it('says what is deleted, quotes it in three lines at most, and states the consequence', () => {
    render(MemoryConfirmDelete, {
      title: 'Delete this fact?',
      quote: 'Prefers short answers.',
      body: 'Only this fact is removed.',
      labels,
      onconfirm: vi.fn(),
      onclose: vi.fn(),
    });
    const dialog = screen.getByRole('dialog', { name: 'Delete this fact?' });
    expect(within(dialog).getByRole('heading', { name: 'Delete this fact?' })).toBeInTheDocument();
    const quote = screen.getByTestId('delete-quote');
    expect(quote).toHaveTextContent('Prefers short answers.');
    // The padded box holds a clamped text with NO padding of its own: padding inside a
    // line-clamped element shows the top of the 4th line under the "…" line.
    const text = within(quote).getByTestId('delete-quote-text');
    expect(text).toHaveClass('line-clamp-3');
    expect(text.className).not.toMatch(/(^|\s)p[xytblr]?-/);
    expect(quote).not.toHaveClass('line-clamp-3');
    expect(dialog).toHaveTextContent('Only this fact is removed.');
  });

  it('has no quote box when nothing is quoted (a summary)', () => {
    render(MemoryConfirmDelete, {
      title: 'Delete the summary of agentcrew?',
      body: 'Helm stops using it.',
      labels,
      onconfirm: vi.fn(),
      onclose: vi.fn(),
    });
    expect(screen.queryByTestId('delete-quote')).toBeNull();
  });

  it('puts Cancel and a danger Delete in the footer; Delete confirms, Cancel and Escape close', async () => {
    const onconfirm = vi.fn();
    const onclose = vi.fn();
    render(MemoryConfirmDelete, { title: 'T', body: 'B', labels, onconfirm, onclose });
    const footer = screen.getByTestId('modal-footer');
    const del = within(footer).getByRole('button', { name: 'Delete' });
    expect(del).toHaveClass('btn-danger');
    await userEvent.click(del);
    expect(onconfirm).toHaveBeenCalled();
    await userEvent.click(within(footer).getByRole('button', { name: 'Cancel' }));
    await userEvent.keyboard('{Escape}');
    expect(onclose).toHaveBeenCalledTimes(2);
  });

  it('shows a failure and disables Delete while it works', () => {
    render(MemoryConfirmDelete, {
      title: 'T',
      body: 'B',
      labels,
      busy: true,
      error: 'Failed to delete fact',
      onconfirm: vi.fn(),
      onclose: vi.fn(),
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to delete fact');
    expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled();
  });
});
