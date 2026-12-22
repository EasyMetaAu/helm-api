import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import MemoryFactsTable from './MemoryFactsTable.svelte';

beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

const labels = {
  subject: 'Subject',
  content: 'Fact',
  importance: 'Importance',
  status: 'Status',
  menu: 'More actions',
  pinned: 'Pinned',
  importanceWords: { low: 'Low', normal: 'Normal', high: 'High' },
  statusWords: {
    active: 'Active',
    superseded: 'Replaced',
    archived: 'Archived',
    pruned: 'Deleted',
  },
  sourceWords: {
    saved: 'Added by hand',
    correction: 'Corrected',
    learned: 'Learned from a conversation',
    disabled: 'Topic turned off',
  },
};
const formatTime = (iso: string) => `at ${iso.slice(0, 10)}`;

function row(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    subject: 'favorite-color',
    text: `Fact text ${id}`,
    importance: 0.5,
    status: 'active' as const,
    superseded: false,
    at: '2026-12-22T12:50:00Z',
    ...over,
  };
}

function headers(): string[] {
  return screen.getAllByRole('columnheader').map((th) => th.textContent?.trim() ?? '');
}

describe('MemoryFactsTable', () => {
  it('has Subject and Fact columns only when every row looks alike', () => {
    render(MemoryFactsTable, {
      rows: [row('a'), row('b')],
      statusFilter: 'active',
      labels,
      formatTime,
    });
    expect(headers()).toEqual(['Subject', 'Fact']);
  });

  it('adds Importance (as a word, never 0.50) only when the loaded rows differ', () => {
    render(MemoryFactsTable, {
      rows: [row('a', { importance: 0.5 }), row('b', { importance: 0.9 }), row('c', { importance: 0.1 })],
      statusFilter: 'active',
      labels,
      formatTime,
    });
    expect(headers()).toEqual(['Subject', 'Fact', 'Importance']);
    expect(screen.getByText('High')).toBeInTheDocument();
    expect(screen.getByText('Low')).toBeInTheDocument();
    expect(screen.getByText('Normal')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/0\.\d\d/);
  });

  it('adds Status only when the filter is not Active, naming replaced facts as Replaced', () => {
    render(MemoryFactsTable, {
      rows: [row('a'), row('b', { superseded: true }), row('c', { status: 'pruned' })],
      statusFilter: 'all',
      labels,
      formatTime,
    });
    expect(headers()).toContain('Status');
    const status = screen.getAllByTestId('fact-status').map((el) => el.textContent?.trim());
    expect(status).toEqual(['Active', 'Replaced', 'Deleted']);
  });

  it('shows the subject as a wrapping chip with no ellipsis, - and _ untouched', () => {
    render(MemoryFactsTable, {
      rows: [row('a', { subject: 'user_favorite-programming-language-for-backend-work' })],
      statusFilter: 'active',
      labels,
      formatTime,
    });
    const chip = screen.getByTestId('fact-subject');
    expect(chip).toHaveTextContent('user_favorite-programming-language-for-backend-work');
    expect(chip).toHaveClass('subject-chip');
    expect(chip.className).not.toMatch(/truncate|text-ellipsis/);
  });

  it('puts "source word · time" under the fact, and no source word when the source is unknown', () => {
    render(MemoryFactsTable, {
      rows: [
        row('a', { source: 'message' }),
        row('b', { source: 'saved' }),
        row('c', { source: 'correction' }),
        row('d', { source: null }),
        row('e', { disabled: true, source: 'message' }),
      ],
      statusFilter: 'active',
      labels,
      formatTime,
    });
    const lines = screen.getAllByTestId('fact-meta').map((el) => el.textContent?.trim());
    expect(lines).toEqual([
      'Learned from a conversation · at 2026-12-22',
      'Added by hand · at 2026-12-22',
      'Corrected · at 2026-12-22',
      'at 2026-12-22',
      'Topic turned off · at 2026-12-22',
    ]);
    expect(document.body.textContent).not.toMatch(/unavailable|unknown/i);
  });

  it('clamps the fact to three lines', () => {
    render(MemoryFactsTable, { rows: [row('a')], statusFilter: 'active', labels, formatTime });
    expect(screen.getByTestId('fact-text')).toHaveClass('line-clamp-3');
  });

  it('marks a pinned fact with a pin icon before its subject', () => {
    render(MemoryFactsTable, {
      rows: [row('a', { pinned: true }), row('b')],
      statusFilter: 'active',
      labels,
      formatTime,
    });
    const rows = screen.getAllByTestId('fact-row');
    expect(within(rows[0] as HTMLElement).getByLabelText('Pinned')).toBeInTheDocument();
    expect(within(rows[1] as HTMLElement).queryByLabelText('Pinned')).toBeNull();
  });

  it('opens a row anywhere it is clicked', async () => {
    const onOpen = vi.fn();
    render(MemoryFactsTable, {
      rows: [row('a')],
      statusFilter: 'active',
      labels,
      formatTime,
      onOpen,
    });
    await userEvent.click(screen.getByTestId('fact-text'));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
  });
});
