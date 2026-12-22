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

  it('splits the text into paragraphs; a short summary stays one column, not a 46rem box', () => {
    render(MemorySummaryCard, { reflections: [current], labels, ...format, testid: 'sum' });
    const body = screen.getByTestId('memory-summary-body');
    expect(within(body).getAllByText(/paragraph\./)).toHaveLength(3);
    expect(body.className).not.toContain('columns-2');
    expect(screen.getByTestId('sum').innerHTML).not.toContain('max-w-[46rem]');
  });

  it('flows a long summary into two columns on a wide card, even when it is one paragraph', () => {
    const long = { ...current, text: 'Long sentence about the project. '.repeat(40).trim() };
    render(MemorySummaryCard, { reflections: [long], labels, ...format, testid: 'sum' });
    const body = screen.getByTestId('memory-summary-body');
    expect(body.className).toContain('@min-[64rem]:columns-2');
    expect(body.innerHTML).not.toContain('break-inside-avoid');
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

  it('shows an empty state with one helpful sentence', () => {
    render(MemorySummaryCard, { reflections: [], labels, ...format, testid: 'sum' });
    const card = screen.getByTestId('sum');
    expect(card).toHaveTextContent('No summary yet');
    expect(card).toHaveTextContent('Helm writes one after a few conversations.');
  });
});
