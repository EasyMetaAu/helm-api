import { render, screen, within } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import MemoryStats from './MemoryStats.svelte';

const labels = {
  facts: 'Remembered',
  factsUnit: 'facts',
  summary: 'Summary updated',
  summaryUnit: 'times',
  conversations: 'Recorded',
  conversationsUnit: 'conversations',
  lastLearned: 'Last learned',
  nothingYet: 'Nothing yet',
  background: 'Background work',
  backgroundUnit: 'items',
  busy: 'Being tidied up',
  stuck: 'Stuck, needs a look',
};

const stats = {
  storage: { activeFacts: 10354, reflections: 6464, threads: 691 },
  queue: { pending: 0, running: 0, staleRunning: 0 },
  activity: { lastFactUpdatedAt: '2026-12-22T12:50:00Z', lastReflectionUpdatedAt: null },
};

const format = {
  formatNumber: (n: number) => n.toLocaleString('en-US'),
  formatTime: (iso: string) => `at ${iso.slice(0, 10)}`,
};

describe('MemoryStats', () => {
  it('while the numbers load, draws the same four cells as grey bars: same grid, no words', () => {
    render(MemoryStats, { stats: null, labels, ...format, testid: 'ms' });
    const strip = screen.getByTestId('ms');
    expect(strip).toHaveAttribute('data-ui', 'stat-strip');
    expect(strip).toHaveAttribute('data-density', 'compact');
    expect(strip).toHaveAttribute('data-count', '4');
    expect(strip).toHaveAttribute('aria-hidden', 'true');
    expect(strip.querySelectorAll('.animate-pulse')).toHaveLength(8);
    expect(strip).not.toHaveTextContent('Remembered');
  });

  it('shows four cells, every number with a unit and a full thousands-separated value', () => {
    render(MemoryStats, { stats, labels, ...format, testid: 'ms' });
    const strip = screen.getByTestId('ms');
    expect(strip).toHaveAttribute('data-count', '4');
    expect(within(strip).getByText('10,354')).toBeInTheDocument();
    expect(strip).toHaveTextContent('10,354facts');
    expect(strip).toHaveTextContent('6,464times');
    expect(strip).toHaveTextContent('691conversations');
    expect(strip).toHaveTextContent('Last learned');
    expect(strip).toHaveTextContent('at 2026-12-22');
    expect(strip.textContent).not.toMatch(/\d+K\b/);
  });

  it('uses the flat band look: label above, the time and the numbers in one size, no tile borders', () => {
    render(MemoryStats, { stats, labels, ...format, testid: 'ms' });
    const strip = screen.getByTestId('ms');
    expect(strip).toHaveAttribute('data-ui', 'stat-strip');
    expect(strip).toHaveAttribute('data-density', 'compact');
    expect(strip).not.toHaveAttribute('data-variant');
    const time = within(screen.getByTestId('memory-stat-last')).getByText('at 2026-12-22');
    const facts = within(screen.getByTestId('memory-stat-facts')).getByText('10,354');
    expect(time).toHaveClass('stat-value');
    expect(facts).toHaveClass('stat-value');
    expect(time.className).toBe(facts.className);
  });

  it('keeps a number and its unit on one line', () => {
    render(MemoryStats, { stats, labels, ...format, testid: 'ms' });
    const unit = within(screen.getByTestId('memory-stat-facts')).getByText('facts');
    expect(unit).toHaveClass('stat-unit');
  });

  it('says "Nothing yet" instead of a dash when nothing was learned', () => {
    render(MemoryStats, {
      stats: { ...stats, activity: { lastFactUpdatedAt: null, lastReflectionUpdatedAt: null } },
      labels,
      ...format,
      testid: 'ms',
    });
    expect(screen.getByTestId('ms')).toHaveTextContent('Nothing yet');
  });

  it('adds a fifth cell for background work only while there is some', () => {
    render(MemoryStats, {
      stats: { ...stats, queue: { pending: 2, running: 1, staleRunning: 0 } },
      labels,
      ...format,
      testid: 'ms',
    });
    const strip = screen.getByTestId('ms');
    expect(strip).toHaveAttribute('data-count', '5');
    const cell = screen.getByTestId('memory-stat-background');
    expect(cell).toHaveTextContent('3items');
    expect(cell).toHaveTextContent('Being tidied up');
    expect(cell).not.toHaveAttribute('data-tone');
  });

  it('marks stuck jobs as a warning with the stuck count', () => {
    render(MemoryStats, {
      stats: { ...stats, queue: { pending: 2, running: 3, staleRunning: 2 } },
      labels,
      ...format,
      testid: 'ms',
    });
    const cell = screen.getByTestId('memory-stat-background');
    expect(cell).toHaveAttribute('data-tone', 'warn');
    expect(cell).toHaveTextContent('2items');
    expect(cell).toHaveTextContent('Stuck, needs a look');
  });
});
