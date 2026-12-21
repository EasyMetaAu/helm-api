import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SaveBar from './SaveBar.svelte';

const labels = {
  changes: '3 changes',
  discard: 'Discard',
  save: 'Save',
  saving: 'Saving…',
  saved: 'Saved',
};

function props(overrides: Record<string, unknown> = {}) {
  return { count: 3, onsave: vi.fn(), ondiscard: vi.fn(), labels, ...overrides };
}

afterEach(() => vi.useRealTimers());

describe('SaveBar', () => {
  it('is not rendered while nothing is unsaved', () => {
    render(SaveBar, props({ count: 0 }));
    expect(screen.queryByTestId('save-bar')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('shows the change count with Discard and Save, and reports clicks', async () => {
    const p = props();
    render(SaveBar, p);
    expect(screen.getByTestId('save-bar-count')).toHaveTextContent('3 changes');
    await fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(p.ondiscard).toHaveBeenCalledTimes(1);
    expect(p.onsave).toHaveBeenCalledTimes(1);
  });

  it('disables both buttons while saving and says so', () => {
    render(SaveBar, props({ saving: true }));
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled();
  });

  it('blocks Save and explains why when the page says the values are invalid', () => {
    render(SaveBar, props({ canSave: false, hint: 'Fix the threshold first' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByText('Fix the threshold first')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeEnabled();
  });

  it('keeps the bar open with the error after a failed save', () => {
    render(SaveBar, props({ error: 'lanes api 400' }));
    expect(screen.getByRole('alert')).toHaveTextContent('lanes api 400');
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it('shows a short Saved note once the changes are gone, then hides the bar', async () => {
    vi.useFakeTimers();
    render(SaveBar, props({ count: 0, saved: true, savedTestid: 'x-saved' }));
    expect(screen.getByTestId('x-saved')).toHaveTextContent('Saved');
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    await vi.advanceTimersByTimeAsync(4100);
    expect(screen.queryByTestId('save-bar')).toBeNull();
  });
});
