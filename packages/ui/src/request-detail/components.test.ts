import { fireEvent, render, screen } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import ConclusionBar from './ConclusionBar.svelte';
import DetailTabs from './DetailTabs.svelte';
import EntityLinks from './EntityLinks.svelte';

const button = (text: string, testid: string) =>
  createRawSnippet(() => ({ render: () => `<button data-testid="${testid}">${text}</button>` }));

describe('ConclusionBar', () => {
  it('shows the sentence, the inline metrics and the actions', () => {
    render(ConclusionBar, {
      tone: 'danger',
      text: 'Rate limited · Tried 3 candidates',
      metrics: [
        { label: 'Latency', value: '7.7s', testid: 'm-latency' },
        { label: 'Cost', value: '$0.0014' },
      ],
      actions: button('Copy', 'copy'),
      nav: button('Next', 'next'),
    });
    const bar = screen.getByTestId('conclusion-bar');
    expect(bar).toHaveAttribute('data-tone', 'danger');
    expect(bar.className).toContain('bg-danger-soft');
    expect(screen.getByTestId('conclusion-text')).toHaveTextContent(
      'Rate limited · Tried 3 candidates',
    );
    expect(screen.getByTestId('m-latency')).toHaveTextContent('7.7s');
    expect(bar).toHaveTextContent('Cost');
    expect(screen.getByTestId('copy')).toBeInTheDocument();
    expect(screen.getByTestId('next')).toBeInTheDocument();
  });

  it('is neutral (no tinted background) for a success and pins itself only from 1024px', () => {
    render(ConclusionBar, { tone: 'success', text: 'Completed by x' });
    const bar = screen.getByTestId('conclusion-bar');
    expect(bar.className).toContain('bg-surface');
    expect(bar.className).not.toContain('soft');
    expect(bar.className).toContain('lg:sticky');
    expect(bar.className).not.toMatch(/(^|\s)sticky/);
  });

  it('shows a caveat as a second muted line under the sentence, and none by default', () => {
    const { unmount } = render(ConclusionBar, { tone: 'neutral', text: 'Completed by x' });
    expect(screen.queryByTestId('conclusion-note')).toBeNull();
    unmount();
    render(ConclusionBar, { tone: 'neutral', text: 'Completed by x', note: 'Not verified' });
    expect(screen.getByTestId('conclusion-text')).toHaveTextContent('Completed by x');
    expect(screen.getByTestId('conclusion-note')).toHaveTextContent('Not verified');
    expect(screen.getByTestId('conclusion-note').className).toContain('text-ink-muted');
  });
});

describe('EntityLinks', () => {
  it('links the entities that have a page and shows the rest as plain text', () => {
    render(EntityLinks, {
      label: 'Related',
      items: [
        { label: 'Key', text: 'Lukin', href: '/keys/k1', testid: 'link-key' },
        { label: 'Session', text: 'abc', testid: 'link-session' },
      ],
    });
    expect(screen.getByTestId('link-key')).toHaveAttribute('href', '/keys/k1');
    expect(screen.getByTestId('link-session').tagName).toBe('SPAN');
    expect(screen.getByRole('navigation', { name: 'Related' })).toBeInTheDocument();
  });

  it('renders nothing for an empty list', () => {
    render(EntityLinks, { label: 'Related', items: [] });
    expect(screen.queryByTestId('entity-links')).toBeNull();
  });
});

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
