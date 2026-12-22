import { render, screen } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import MemoryFactForm from './MemoryFactForm.svelte';

const labels = {
  subject: 'Subject',
  subjectPlaceholder: 'e.g. favorite number',
  subjectHelp: 'A one-line topic. A newer fact on the same topic replaces this one.',
  subjectFixedHelp: 'The topic decides whether two facts are about the same thing, so it cannot change.',
  text: 'Fact',
  textPlaceholder: "e.g. The user's favorite number is 42.",
  importance: 'Importance',
  importanceWords: { low: 'Low', normal: 'Normal', high: 'High' },
  status: 'Status',
  statusWords: { active: 'Active', archived: 'Archived', pruned: 'Deleted' },
  cancel: 'Cancel',
  add: 'Add fact',
  save: 'Save changes',
};

describe('MemoryFactForm (add)', () => {
  it('starts empty with Normal importance, and cannot be saved until subject and fact are filled', async () => {
    const onsubmit = vi.fn();
    render(MemoryFactForm, { mode: 'add', labels, onsubmit, oncancel: vi.fn() });
    expect(screen.getByRole('radio', { name: 'Normal' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.queryByRole('radiogroup', { name: 'Status' })).toBeNull();
    const save = screen.getByRole('button', { name: 'Add fact' });
    expect(save).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Subject'), '  favorite number ');
    expect(save).toBeDisabled();
    await userEvent.type(screen.getByLabelText('Fact'), ' It is 42. ');
    expect(save).toBeEnabled();
    await userEvent.click(screen.getByRole('radio', { name: 'High' }));
    await userEvent.click(save);
    expect(onsubmit).toHaveBeenCalledWith({
      subject: 'favorite number',
      text: 'It is 42.',
      importance: 0.8,
      status: 'active',
    });
  });

  it('explains the subject in one sentence and uses no number field for importance', () => {
    render(MemoryFactForm, { mode: 'add', labels, onsubmit: vi.fn(), oncancel: vi.fn() });
    expect(
      screen.getByText('A one-line topic. A newer fact on the same topic replaces this one.'),
    ).toBeInTheDocument();
    expect(document.querySelector('input[type="number"]')).toBeNull();
  });

  it('shows a failure inline and a disabled button while saving', () => {
    render(MemoryFactForm, {
      mode: 'add',
      labels,
      saving: true,
      error: 'Failed to create fact',
      onsubmit: vi.fn(),
      oncancel: vi.fn(),
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to create fact');
    expect(screen.getByRole('button', { name: 'Add fact' })).toBeDisabled();
  });
});

describe('MemoryFactForm (edit)', () => {
  const initial = { subject: 'favorite-color', text: 'Blue', importance: 0.6, status: 'active' as const };

  it('shows the subject read-only with the reason, and a Status control', () => {
    render(MemoryFactForm, { mode: 'edit', initial, labels, onsubmit: vi.fn(), oncancel: vi.fn() });
    const subject = screen.getByLabelText('Subject');
    expect(subject).toHaveValue('favorite-color');
    expect(subject).toHaveAttribute('readonly');
    expect(
      screen.getByText(
        'The topic decides whether two facts are about the same thing, so it cannot change.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Status' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled();
  });

  it('preselects the nearest importance but keeps the original number until the user changes it', async () => {
    const onsubmit = vi.fn();
    render(MemoryFactForm, { mode: 'edit', initial, labels, onsubmit, oncancel: vi.fn() });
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

  it('can archive or delete through the status control', async () => {
    const onsubmit = vi.fn();
    render(MemoryFactForm, { mode: 'edit', initial, labels, onsubmit, oncancel: vi.fn() });
    await userEvent.click(screen.getByRole('radio', { name: 'Archived' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(onsubmit).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'archived' }));
  });

  it('reports cancel', async () => {
    const oncancel = vi.fn();
    render(MemoryFactForm, { mode: 'edit', initial, labels, onsubmit: vi.fn(), oncancel });
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(oncancel).toHaveBeenCalled();
  });
});
