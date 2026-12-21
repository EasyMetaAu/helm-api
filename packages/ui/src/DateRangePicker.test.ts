import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import DateRangeHarness from './test/DateRangeHarness.svelte';

const trigger = () => screen.getByTestId('range');
const panel = () => screen.getByRole('dialog', { name: 'Choose dates' });
const day = (key: string) => within(panel()).getByTestId(`day-${key}`);

describe('DateRangePicker', () => {
  it('shows the placeholder, or the applied range in natural local format', () => {
    const { unmount } = render(DateRangeHarness);
    expect(trigger()).toHaveTextContent('Custom range');
    unmount();
    render(DateRangeHarness, { initialStart: '2020-12-01', initialEnd: '2020-12-07' });
    expect(trigger()).toHaveTextContent('Dec 1, 2020 – Dec 7, 2020');
  });

  it('opens a dialog in <body> (outside an overflow:hidden ancestor) with From/To fields and a month grid', async () => {
    const user = userEvent.setup();
    render(DateRangeHarness, { initialStart: '2026-12-01', initialEnd: '2026-12-07' });
    expect(trigger()).toHaveAttribute('aria-haspopup', 'dialog');
    await user.click(trigger());
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('clip').contains(panel())).toBe(false);
    expect(panel().parentElement).toBe(document.body);
    expect(within(panel()).getByRole('button', { name: /From/ })).toBeInTheDocument();
    expect(within(panel()).getByRole('button', { name: /To/ })).toBeInTheDocument();
    expect(within(panel()).getByRole('grid')).toHaveAccessibleName('December 2026');
    expect(within(panel()).getAllByRole('columnheader')).toHaveLength(7);
    expect(day('2026-12-01')).toHaveAttribute('aria-selected', 'true');
    expect(day('2026-12-04')).toHaveAttribute('aria-selected', 'true'); // inside the range
    expect(day('2026-12-09')).toHaveAttribute('aria-selected', 'false');
  });

  it('picks a start and an end, then Apply reports them and closes', async () => {
    const user = userEvent.setup();
    const onapply = vi.fn();
    render(DateRangeHarness, { max: '2026-12-21', onapply });
    await user.click(trigger());
    // No range yet: the calendar opens on the latest allowed month.
    await user.click(day('2026-12-03'));
    expect(within(panel()).getByRole('button', { name: /Apply/ })).toBeDisabled();
    await user.click(day('2026-12-09'));
    await user.click(within(panel()).getByRole('button', { name: /Apply/ }));
    expect(onapply).toHaveBeenCalledExactlyOnceWith('2026-12-03', '2026-12-09');
    expect(screen.getByTestId('bound')).toHaveTextContent('2026-12-03|2026-12-09');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
  });

  it('puts an earlier second click first (range stays ordered)', async () => {
    const user = userEvent.setup();
    const onapply = vi.fn();
    render(DateRangeHarness, { max: '2026-12-21', onapply });
    await user.click(trigger());
    await user.click(day('2026-12-10'));
    await user.click(day('2026-12-02'));
    await user.click(within(panel()).getByRole('button', { name: /Apply/ }));
    expect(onapply).toHaveBeenCalledExactlyOnceWith('2026-12-02', '2026-12-10');
  });

  it('disables days after `max`', async () => {
    const user = userEvent.setup();
    render(DateRangeHarness, { max: '2026-12-21' });
    await user.click(trigger());
    expect(day('2026-12-21')).toBeEnabled();
    expect(day('2026-12-22')).toBeDisabled();
  });

  it('navigates months with the header buttons', async () => {
    const user = userEvent.setup();
    render(DateRangeHarness, { max: '2026-12-21' });
    await user.click(trigger());
    await user.click(within(panel()).getByRole('button', { name: 'Previous month' }));
    expect(within(panel()).getByRole('grid')).toHaveAccessibleName('November 2026');
    expect(within(panel()).getByRole('button', { name: 'Next month' })).toBeEnabled();
  });

  it('is fully keyboard operable: arrows move focus, Enter picks, PageUp changes month, Escape closes', async () => {
    const user = userEvent.setup();
    const onapply = vi.fn();
    render(DateRangeHarness, {
      initialStart: '2026-12-10',
      initialEnd: '2026-12-12',
      max: '2026-12-21',
      onapply,
    });
    trigger().focus();
    await user.keyboard('{Enter}');
    expect(day('2026-12-10')).toHaveFocus();
    await user.keyboard('{ArrowRight}{ArrowDown}');
    expect(day('2026-12-18')).toHaveFocus();
    await user.keyboard('{PageUp}');
    expect(within(panel()).getByRole('grid')).toHaveAccessibleName('November 2026');
    expect(day('2026-11-18')).toHaveFocus();
    await user.keyboard('{Enter}'); // picks the start (next = start)
    await user.keyboard('{ArrowRight}{Enter}'); // end = 19 Nov
    await user.tab(); // Clear
    await user.tab(); // Apply
    await user.keyboard('{Enter}');
    expect(onapply).toHaveBeenCalledExactlyOnceWith('2026-11-18', '2026-11-19');

    await user.keyboard('{Enter}'); // reopen from the focused trigger
    expect(panel()).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
  });

  it('closes on an outside click without applying', async () => {
    const user = userEvent.setup();
    const onapply = vi.fn();
    render(DateRangeHarness, { max: '2026-12-21', onapply });
    await user.click(trigger());
    await user.click(day('2026-12-03'));
    await user.click(document.body);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(onapply).not.toHaveBeenCalled();
    expect(screen.getByTestId('bound')).toHaveTextContent('|');
  });

  it('Clear resets the range and reports it', async () => {
    const user = userEvent.setup();
    const onclear = vi.fn();
    render(DateRangeHarness, { initialStart: '2026-12-01', initialEnd: '2026-12-07', onclear });
    await user.click(trigger());
    await user.click(within(panel()).getByRole('button', { name: /Clear/ }));
    expect(onclear).toHaveBeenCalledOnce();
    expect(screen.getByTestId('bound')).toHaveTextContent('|');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
