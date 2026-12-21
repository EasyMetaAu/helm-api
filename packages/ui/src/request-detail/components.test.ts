import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import DetailTabs from './DetailTabs.svelte';

describe('DetailTabs', () => {
  const tabs = [
    { id: 'conversation', label: 'Conversation' },
    { id: 'request', label: 'Request' },
    { id: 'response', label: 'Response' },
  ];

  it('marks the active tab and reports a click', async () => {
    const onselect = vi.fn();
    render(DetailTabs, { tabs, active: 'request', onselect, label: 'Content', idPrefix: 'rd' });
    expect(screen.getByRole('tab', { name: 'Request' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Response' })).toHaveAttribute('aria-selected', 'false');
    await fireEvent.click(screen.getByRole('tab', { name: 'Response' }));
    expect(onselect).toHaveBeenCalledWith('response');
  });

  it('moves between tabs with the arrow keys, wrapping at both ends', async () => {
    const onselect = vi.fn();
    render(DetailTabs, { tabs, active: 'response', onselect, label: 'Content', idPrefix: 'rd' });
    const strip = screen.getByRole('tablist');
    await fireEvent.keyDown(strip, { key: 'ArrowRight' });
    expect(onselect).toHaveBeenLastCalledWith('conversation');
    await fireEvent.keyDown(strip, { key: 'ArrowLeft' });
    expect(onselect).toHaveBeenLastCalledWith('request');
    await fireEvent.keyDown(strip, { key: 'Home' });
    expect(onselect).toHaveBeenLastCalledWith('conversation');
    await fireEvent.keyDown(strip, { key: 'End' });
    expect(onselect).toHaveBeenLastCalledWith('response');
  });
});
