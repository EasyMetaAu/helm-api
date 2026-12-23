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
  time: 'Updated',
  sourceWords: {
    saved: 'Added by hand',
    correction: 'Corrected',
    disabled: 'Topic turned off',
  },
};
const formatTime = (iso: string) => `at ${iso.slice(0, 10)}`;
const formatTimeFull = (iso: string) => `full ${iso.slice(0, 19)}`;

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
  it('has Subject, Fact and Updated columns only when every row looks alike', () => {
    render(MemoryFactsTable, {
      rows: [row('a'), row('b')],
      statusFilter: 'active',
      labels,
      formatTime,
    });
    expect(headers()).toEqual(['Subject', 'Fact', 'Updated']);
  });

  it('adds Importance (as a word, never 0.50) only when the loaded rows differ', () => {
    render(MemoryFactsTable, {
      rows: [row('a', { importance: 0.5 }), row('b', { importance: 0.9 }), row('c', { importance: 0.1 })],
      statusFilter: 'active',
      labels,
      formatTime,
    });
    expect(headers()).toEqual(['Subject', 'Fact', 'Importance', 'Updated']);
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

  it('shows the subject as plain medium text that wraps: no pill, no ellipsis, - and _ untouched', () => {
    render(MemoryFactsTable, {
      rows: [row('a', { subject: 'user_favorite-programming-language-for-backend-work' })],
      statusFilter: 'active',
      labels,
      formatTime,
    });
    const subject = screen.getByTestId('fact-subject');
    expect(subject).toHaveTextContent('user_favorite-programming-language-for-backend-work');
    expect(subject).toHaveClass('font-medium', 'text-ink');
    expect(subject).not.toHaveClass('subject-chip');
    expect(subject.className).not.toMatch(/truncate|text-ellipsis|bg-/);
  });

  it('puts the time in its own right-hand column: muted, one line, the full time in the title', () => {
    render(MemoryFactsTable, {
      rows: [row('a')],
      statusFilter: 'active',
      labels,
      formatTime,
      formatTimeFull,
    });
    const time = screen.getByTestId('fact-time');
    expect(time).toHaveTextContent('at 2026-12-22');
    expect(time).toHaveAttribute('title', 'full 2026-12-22T12:50:00');
    expect(time).toHaveClass('whitespace-nowrap', 'text-ink-muted');
    expect(headers().at(-1)).toBe('Updated');
    expect(screen.getByTestId('fact-row').querySelector('td:last-child')).toBeTruthy();
  });

  it('writes a source caption under the fact only when it says something', () => {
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
    const rows = screen.getAllByTestId('fact-row');
    const captions = rows.map(
      (r) => within(r).queryByTestId('fact-meta')?.textContent?.trim() ?? null,
    );
    expect(captions).toEqual([null, 'Added by hand', 'Corrected', null, 'Topic turned off']);
    expect(document.body.textContent).not.toMatch(/Learned from|unavailable|unknown/i);
    // the time is never repeated inside the caption
    expect(document.body.querySelectorAll('[data-testid="fact-meta"]')).toHaveLength(3);
  });

  it('top-aligns every cell so subject, fact and time start on one line', () => {
    render(MemoryFactsTable, { rows: [row('a')], statusFilter: 'active', labels, formatTime });
    expect(screen.getByTestId('fact-list')).toHaveAttribute('data-valign', 'top');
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
