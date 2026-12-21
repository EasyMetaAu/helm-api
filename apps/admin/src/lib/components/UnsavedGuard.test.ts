import { fireEvent, render, screen } from '@testing-library/svelte';
import { beforeEach, describe, expect, it } from 'vitest';
import { fireBeforeNavigate, goto, resetBeforeNavigate } from '$lib/test/app-navigation.mock';
import UnsavedGuard from './UnsavedGuard.svelte';

describe('UnsavedGuard', () => {
  beforeEach(() => {
    resetBeforeNavigate();
    goto.mockClear();
  });

  it('lets every navigation through while nothing is unsaved', () => {
    render(UnsavedGuard, { dirty: false });
    const { cancel } = fireBeforeNavigate({ to: 'http://localhost/policies' });
    expect(cancel).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('holds back a move to another page and asks first', async () => {
    render(UnsavedGuard, { dirty: true });
    const { cancel } = fireBeforeNavigate({ to: 'http://localhost/policies' });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByRole('dialog', { name: 'Leave without saving?' }),
    ).toBeInTheDocument();
  });

  it('does not interfere with a change of the address on the same page (?tab=, ?section=)', () => {
    render(UnsavedGuard, { dirty: true });
    const { cancel } = fireBeforeNavigate({
      from: 'http://localhost/classifier',
      to: 'http://localhost/classifier?tab=review',
    });
    expect(cancel).not.toHaveBeenCalled();
  });

  it('uses the browser prompt for a reload or a closed tab', () => {
    render(UnsavedGuard, { dirty: true });
    const { cancel } = fireBeforeNavigate({ type: 'leave', to: null });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the page when the user chooses to keep editing', async () => {
    render(UnsavedGuard, { dirty: true });
    fireBeforeNavigate({ to: 'http://localhost/policies' });
    await fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(goto).not.toHaveBeenCalled();
  });

  it('goes on to the page that was asked for when the user leaves anyway', async () => {
    render(UnsavedGuard, { dirty: true });
    fireBeforeNavigate({ to: 'http://localhost/policies?rule=2' });
    await fireEvent.click(await screen.findByRole('button', { name: 'Leave without saving' }));
    expect(goto).toHaveBeenCalledTimes(1);
    expect(String(goto.mock.calls[0][0])).toBe('http://localhost/policies?rule=2');
    // The follow-up navigation must not be held back a second time.
    const { cancel } = fireBeforeNavigate({ to: 'http://localhost/policies?rule=2' });
    expect(cancel).not.toHaveBeenCalled();
  });
});
