import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import MemorySummaryDialog from './MemorySummaryDialog.svelte';

const labels = {
  title: 'Edit summary',
  field: 'Summary text',
  help: 'Separate paragraphs with a blank line.',
  cancel: 'Cancel',
  save: 'Save changes',
  close: 'Close dialog',
};

describe('MemorySummaryDialog', () => {
  it('sizes the dialog to a text area of fixed height, with no resize grip', () => {
    render(MemorySummaryDialog, { initial: 'Old text', labels, onsubmit: vi.fn(), onclose: vi.fn() });
    const dialog = screen.getByRole('dialog', { name: 'Edit summary' });
    // No tabs or filters: the panel fits its content (capped), the text area keeps one height.
    expect(dialog.className).toContain('max-h-[min(46rem');
    const box = screen.getByLabelText('Summary text');
    expect(box).toHaveValue('Old text');
    expect(box.className).toContain('resize-none');
    expect(box.className).toContain('h-[min(22rem');
    expect(screen.getByText('Separate paragraphs with a blank line.')).toBeInTheDocument();
    expect(screen.getByTestId('modal-body').className).toContain('overflow-y-auto');
  });

  it('saves the trimmed text; Cancel and Escape close', async () => {
    const onsubmit = vi.fn();
    const onclose = vi.fn();
    render(MemorySummaryDialog, { initial: 'Old', labels, onsubmit, onclose });
    const box = screen.getByLabelText('Summary text');
    await userEvent.clear(box);
    await userEvent.type(box, '  New text  ');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onsubmit).toHaveBeenCalledWith('New text');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.keyboard('{Escape}');
    expect(onclose).toHaveBeenCalledTimes(2);
  });

  it('cannot save an empty summary, and says so', async () => {
    const onsubmit = vi.fn();
    render(MemorySummaryDialog, { initial: 'Old', labels, onsubmit, onclose: vi.fn() });
    await userEvent.clear(screen.getByLabelText('Summary text'));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onsubmit).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Summary text')).toHaveFocus();
  });

  it('shows a failure under the title and disables Save while saving', () => {
    render(MemorySummaryDialog, {
      initial: 'x',
      labels,
      saving: true,
      error: 'Failed to update summary',
      onsubmit: vi.fn(),
      onclose: vi.fn(),
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to update summary');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });
});
