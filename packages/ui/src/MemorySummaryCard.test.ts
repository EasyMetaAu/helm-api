import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import MemorySummaryCard from './MemorySummaryCard.svelte';

const labels = {
  title: 'Project summary',
  meta: 'Last updated {time} · updated {count} times',
  edit: 'Edit',
  delete: 'Delete',
  previous: 'Earlier versions',
  empty: 'No summary yet',
  emptyHelp: 'Helm writes one after a few conversations.',
  archived: 'Archived',
  loading: 'Loading…',
};
const format = {
  formatNumber: (n: number) => n.toLocaleString('en-US'),
  formatTime: (iso: string) => `on ${iso.slice(0, 10)}`,
};
const current = {
  id: 'r1',
  text: 'First paragraph.\n\nSecond paragraph.\n\nThird paragraph.',
  version: 6464,
  updatedAt: '2026-12-22T12:50:00Z',
  status: 'active' as const,
};

describe('MemorySummaryCard', () => {
  it('titles the card and says when it was last updated and how many times, with no "version"', () => {
    render(MemorySummaryCard, { reflections: [current], labels, ...format, testid: 'sum' });
    const card = screen.getByTestId('sum');
    expect(within(card).getByRole('heading', { name: 'Project summary' })).toBeInTheDocument();
    expect(card).toHaveTextContent('Last updated on 2026-12-22 · updated 6,464 times');
    expect(card.textContent?.toLowerCase()).not.toContain('version');
  });

  it('while the summary loads, draws grey text lines in the card (named for a screen reader), not the word "Loading…"', () => {
    render(MemorySummaryCard, { reflections: [], loading: true, labels, ...format, testid: 'sum' });
    const card = screen.getByTestId('sum');
    expect(within(card).getByRole('heading', { name: 'Project summary' })).toBeInTheDocument();
    const skeleton = within(card).getByTestId('memory-summary-skeleton');
    expect(skeleton).toHaveAttribute('role', 'status');
    expect(skeleton).toHaveAttribute('aria-label', 'Loading…');
    expect(skeleton.querySelectorAll('.animate-pulse').length).toBeGreaterThanOrEqual(3);
    expect(card).not.toHaveTextContent('Loading…');
    expect(card).not.toHaveTextContent('No summary yet');
  });

  it('gives the empty state the same air as the facts empty state: the card leaves the padding to it', () => {
    render(MemorySummaryCard, { reflections: [], labels, ...format, testid: 'sum' });
    const card = screen.getByTestId('sum');
    expect(card).toHaveAttribute('data-padding', 'none');
    expect(card).toHaveTextContent('No summary yet');
  });

  it('keeps the normal card padding once there is a summary to read', () => {
    render(MemorySummaryCard, { reflections: [current], labels, ...format, testid: 'sum' });
    expect(screen.getByTestId('sum')).not.toHaveAttribute('data-padding');
  });

  it('keeps the text own paragraphs as paragraphs, with no 46rem box', () => {
    render(MemorySummaryCard, { reflections: [current], labels, ...format, testid: 'sum' });
    const body = screen.getByTestId('memory-summary-body');
    expect(within(body).getAllByText(/paragraph\./)).toHaveLength(3);
    expect(body.querySelector('ul')).toBeNull();
    expect(screen.getByTestId('sum').innerHTML).not.toContain('max-w-[46rem]');
  });

  it('turns one long block of three or more sentences into a list, one sentence per item', () => {
    const wall = {
      ...current,
      text: 'The project uses Hono. Tests run with Vitest. Releases need a green CI. Never push to main.',
    };
    render(MemorySummaryCard, { reflections: [wall], labels, ...format, locale: 'en', testid: 'sum' });
    const body = screen.getByTestId('memory-summary-body');
    const items = within(body).getAllByRole('listitem');
    expect(items.map((li) => li.textContent?.trim())).toEqual([
      'The project uses Hono.',
      'Tests run with Vitest.',
      'Releases need a green CI.',
      'Never push to main.',
    ]);
    const list = body.querySelector('ul') as HTMLElement;
    expect(list.className).toContain('@min-[60rem]:columns-2');
    expect(list.className).toContain('@min-[110rem]:columns-3');
    expect(items[0]?.className).toContain('break-inside-avoid');
  });

  it('keeps one or two sentences as a paragraph', () => {
    const short = { ...current, text: 'Only one thing. And another.' };
    render(MemorySummaryCard, { reflections: [short], labels, ...format, locale: 'en', testid: 'sum' });
    const body = screen.getByTestId('memory-summary-body');
    expect(body.querySelector('ul')).toBeNull();
    expect(within(body).getAllByText('Only one thing. And another.')).toHaveLength(1);
  });

  it('puts Edit and Delete in the card header as shared buttons that report the current summary', async () => {
    const onEdit = vi.fn();
    const onDelete = vi.fn();
    render(MemorySummaryCard, {
      reflections: [current],
      labels,
      ...format,
      onEdit,
      onDelete,
      testid: 'sum',
    });
    const edit = screen.getByRole('button', { name: 'Edit' });
    const del = screen.getByRole('button', { name: 'Delete' });
    expect(edit).toHaveClass('btn-secondary');
    expect(del).toHaveClass('btn-quiet-danger');
    await userEvent.click(edit);
    await userEvent.click(del);
    expect(onEdit).toHaveBeenCalledWith(current);
    expect(onDelete).toHaveBeenCalledWith(current);
  });

  it('hides Edit and Delete when no handler is given (a read-only viewer)', () => {
    render(MemorySummaryCard, { reflections: [current], labels, ...format });
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  it('lists archived summaries under a muted "Earlier versions" section only when asked', () => {
    const old = { ...current, id: 'r0', version: 6463, status: 'archived' as const, text: 'Old text.' };
    const { unmount } = render(MemorySummaryCard, {
      reflections: [current, old],
      showPrevious: false,
      labels,
      ...format,
    });
    expect(screen.queryByText('Earlier versions')).toBeNull();
    expect(screen.queryByText('Old text.')).toBeNull();
    unmount();
    render(MemorySummaryCard, {
      reflections: [current, old],
      showPrevious: true,
      labels,
      ...format,
    });
    expect(screen.getByText('Earlier versions')).toBeInTheDocument();
    expect(screen.getByText('Old text.')).toBeInTheDocument();
  });

  it('lists an older version of three sentences the same way', () => {
    const old = {
      ...current,
      id: 'r0',
      status: 'archived' as const,
      text: 'Old one. Old two. Old three.',
    };
    render(MemorySummaryCard, {
      reflections: [current, old],
      showPrevious: true,
      labels,
      ...format,
      locale: 'en',
    });
    const previous = screen.getByTestId('memory-summary-previous');
    expect(within(previous).getAllByRole('listitem')).toHaveLength(3);
  });

  it('shows an empty state with one helpful sentence', () => {
    render(MemorySummaryCard, { reflections: [], labels, ...format, testid: 'sum' });
    const card = screen.getByTestId('sum');
    expect(card).toHaveTextContent('No summary yet');
    expect(card).toHaveTextContent('Helm writes one after a few conversations.');
  });
});
