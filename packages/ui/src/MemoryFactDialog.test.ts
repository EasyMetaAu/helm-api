import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import MemoryFactDialog from './MemoryFactDialog.svelte';

const labels = {
  addTitle: 'Add fact',
  editTitle: 'Edit fact',
  subject: 'Subject',
  subjectPlaceholder: 'e.g. favorite number',
  subjectHelp: 'A one-line topic. A newer fact on the same topic replaces this one.',
  subjectFixedHelp: 'The topic decides whether two facts are about the same thing, so it cannot change.',
  subjectRequired: 'Enter a subject.',
  text: 'Fact',
  textPlaceholder: "e.g. The user's favorite number is 42.",
  textRequired: 'Write the fact.',
  importance: 'Importance',
  importanceWords: { low: 'Low', normal: 'Normal', high: 'High' },
  status: 'Status',
  statusWords: { active: 'Active', archived: 'Archived', pruned: 'Deleted' },
  cancel: 'Cancel',
  add: 'Add fact',
  save: 'Save changes',
  delete: 'Delete fact',
  close: 'Close dialog',
};

type Props = ComponentProps<typeof MemoryFactDialog>;

function base(over: Partial<Props> & Pick<Props, 'mode'>): Props {
  return { labels, onsubmit: vi.fn(), onclose: vi.fn(), ...over };
}

describe('MemoryFactDialog (add)', () => {
  it('is one dialog with a title, a fixed header and footer, Normal importance preselected', () => {
    render(MemoryFactDialog, base({ mode: 'add' }));
    const dialog = screen.getByRole('dialog', { name: 'Add fact' });
    expect(within(screen.getByTestId('modal-header')).getByRole('heading', { name: 'Add fact' })).toBeTruthy();
    expect(dialog.className).toContain('overflow-hidden');
    expect(screen.getByRole('radio', { name: 'Normal' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByRole('radiogroup', { name: 'Status' })).toBeNull();
    expect(document.querySelector('input[type="number"]')).toBeNull();
  });

  it('keeps the submit button enabled and says what is missing under the field, then focuses it', async () => {
    const onsubmit = vi.fn();
    render(MemoryFactDialog, base({ mode: 'add', onsubmit }));
    const submit = screen.getByRole('button', { name: 'Add fact' });
    expect(submit).toBeEnabled();
    await userEvent.click(submit);
    expect(onsubmit).not.toHaveBeenCalled();
    expect(screen.getByText('Enter a subject.')).toBeInTheDocument();
    expect(screen.getByLabelText('Subject')).toHaveFocus();
    expect(screen.getByLabelText('Subject')).toHaveAttribute('aria-invalid', 'true');

    await userEvent.type(screen.getByLabelText('Subject'), 'favorite number');
    expect(screen.queryByText('Enter a subject.')).toBeNull();
    await userEvent.click(submit);
    expect(screen.getByText('Write the fact.')).toBeInTheDocument();
    expect(screen.getByLabelText('Fact')).toHaveFocus();
    expect(onsubmit).not.toHaveBeenCalled();
  });

  it('submits trimmed values with the chosen importance', async () => {
    const onsubmit = vi.fn();
    render(MemoryFactDialog, base({ mode: 'add', onsubmit }));
    await userEvent.type(screen.getByLabelText('Subject'), '  favorite number ');
    await userEvent.type(screen.getByLabelText('Fact'), ' It is 42. ');
    await userEvent.click(screen.getByRole('radio', { name: 'High' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add fact' }));
    expect(onsubmit).toHaveBeenCalledWith({
      subject: 'favorite number',
      text: 'It is 42.',
      importance: 0.8,
      status: 'active',
    });
  });

  it('explains the subject in one sentence; the fact box grows with its text and has no grip', () => {
    render(MemoryFactDialog, base({ mode: 'add' }));
    expect(
      screen.getByText('A one-line topic. A newer fact on the same topic replaces this one.'),
    ).toBeInTheDocument();
    const box = screen.getByLabelText('Fact');
    expect(box.tagName).toBe('TEXTAREA');
    expect(box.className).toContain('field-sizing:content');
    expect(box.className).toContain('resize-none');
  });

  it('shows a failure under the title and disables the button only while saving', () => {
    render(MemoryFactDialog, base({ mode: 'add', saving: true, error: 'Failed to create fact' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to create fact');
    expect(screen.getByRole('button', { name: 'Add fact' })).toBeDisabled();
  });

  it('has no delete button', () => {
    render(MemoryFactDialog, base({ mode: 'add', ondelete: vi.fn() }));
    expect(screen.queryByRole('button', { name: 'Delete fact' })).toBeNull();
  });
});

describe('MemoryFactDialog (edit)', () => {
  const initial = { subject: 'favorite-color', text: 'Blue', importance: 0.6, status: 'active' as const };

  it('shows the subject as text, not an input, with the reason it cannot change', () => {
    render(MemoryFactDialog, base({ mode: 'edit', initial }));
    expect(screen.queryByLabelText('Subject')).toBeNull();
    expect(screen.getByTestId('fact-subject-readonly')).toHaveTextContent('favorite-color');
    expect(document.querySelector('input[readonly]')).toBeNull();
    expect(
      screen.getByText(
        'The topic decides whether two facts are about the same thing, so it cannot change.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
  });

  it('offers Active and Archived only; Deleted appears only for a fact that is already deleted', () => {
    const { unmount } = render(MemoryFactDialog, base({ mode: 'edit', initial }));
    const group = screen.getByRole('radiogroup', { name: 'Status' });
    expect(within(group).getAllByRole('radio').map((r) => r.textContent?.trim())).toEqual([
      'Active',
      'Archived',
    ]);
    unmount();
    render(MemoryFactDialog, base({ mode: 'edit', initial: { ...initial, status: 'pruned' } }));
    const again = screen.getByRole('radiogroup', { name: 'Status' });
    expect(within(again).getAllByRole('radio').map((r) => r.textContent?.trim())).toEqual([
      'Active',
      'Archived',
      'Deleted',
    ]);
    expect(screen.getByRole('radio', { name: 'Deleted' })).toHaveAttribute('aria-checked', 'true');
  });

  it('puts a quiet-danger Delete at the left of the footer that leads to the confirmation', async () => {
    const ondelete = vi.fn();
    render(MemoryFactDialog, base({ mode: 'edit', initial, ondelete }));
    const footer = screen.getByTestId('modal-footer');
    const del = within(footer).getByRole('button', { name: 'Delete fact' });
    expect(del).toHaveClass('btn-quiet-danger');
    expect(footer.querySelector('button')).toBe(del);
    await userEvent.click(del);
    expect(ondelete).toHaveBeenCalled();
  });

  it('preselects the nearest importance but keeps the original number until the user changes it', async () => {
    const onsubmit = vi.fn();
    render(MemoryFactDialog, base({ mode: 'edit', initial, onsubmit }));
    expect(screen.getByRole('radio', { name: 'Normal' })).toHaveAttribute('aria-checked', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onsubmit).toHaveBeenLastCalledWith({
      subject: 'favorite-color',
      text: 'Blue',
      importance: 0.6,
      status: 'active',
    });
    await userEvent.click(screen.getByRole('radio', { name: 'Low' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onsubmit).toHaveBeenLastCalledWith(expect.objectContaining({ importance: 0.2 }));
  });

  it('can archive through the status control', async () => {
    const onsubmit = vi.fn();
    render(MemoryFactDialog, base({ mode: 'edit', initial, onsubmit }));
    await userEvent.click(screen.getByRole('radio', { name: 'Archived' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onsubmit).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'archived' }));
  });

  it('closes from Cancel and Escape', async () => {
    const onclose = vi.fn();
    render(MemoryFactDialog, base({ mode: 'edit', initial, onclose }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onclose).toHaveBeenCalledTimes(1);
    await userEvent.keyboard('{Escape}');
    expect(onclose).toHaveBeenCalledTimes(2);
  });
});
