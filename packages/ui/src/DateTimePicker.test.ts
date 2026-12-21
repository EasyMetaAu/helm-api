import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import DateTimeHarness from './test/DateTimeHarness.svelte';

const trigger = () => screen.getByTestId('dt');
const panel = () => screen.getByRole('dialog', { name: 'Choose date and time' });
const day = (key: string) => within(panel()).getByTestId(`day-${key}`);
const hour = () => within(panel()).getByRole('textbox', { name: 'Hour' });
const minute = () => within(panel()).getByRole('textbox', { name: 'Minute' });

describe('DateTimePicker', () => {
  it('shows the placeholder, or the value in natural local format', () => {
    const { unmount } = render(DateTimeHarness);
    expect(trigger()).toHaveTextContent('Choose date and time');
    unmount();
    render(DateTimeHarness, { initial: '2020-11-09T07:05' });
    expect(trigger()).toHaveTextContent('Nov 9, 2020, 7:05 AM');
    expect(trigger()).toHaveAttribute('aria-haspopup', 'dialog');
  });

  it('opens a dialog in <body> outside overflow:hidden, with the value selected', async () => {
    const user = userEvent.setup();
    render(DateTimeHarness, { initial: '2026-11-09T07:05' });
    await user.click(trigger());
    expect(screen.getByTestId('clip').contains(panel())).toBe(false);
    expect(panel().parentElement).toBe(document.body);
    expect(within(panel()).getByRole('grid')).toHaveAccessibleName('November 2026');
    expect(day('2026-11-09')).toHaveAttribute('aria-selected', 'true');
    expect(hour()).toHaveValue('07');
    expect(minute()).toHaveValue('05');
  });

  it('exposes stable test hooks that do not depend on the UI language', async () => {
    const user = userEvent.setup();
    render(DateTimeHarness, { initial: '2026-11-09T07:05' });
    await user.click(trigger());
    expect(within(panel()).getByRole('grid')).toHaveAttribute('data-month', '2026-11');
    await user.click(within(panel()).getByTestId('datetime-next'));
    expect(within(panel()).getByRole('grid')).toHaveAttribute('data-month', '2026-12');
    await user.click(within(panel()).getByTestId('datetime-prev'));
    expect(within(panel()).getByTestId('datetime-hour')).toHaveValue('07');
    expect(within(panel()).getByTestId('datetime-minute')).toHaveValue('05');
    expect(within(panel()).getByTestId('datetime-apply')).toBeEnabled();
  });

  it('picks a day and a time, and Apply writes YYYY-MM-DDTHH:mm', async () => {
    const user = userEvent.setup();
    const onchange = vi.fn();
    render(DateTimeHarness, { initial: '2026-11-09T07:05', onchange });
    await user.click(trigger());
    await user.click(day('2026-11-12'));
    await user.clear(hour());
    await user.type(hour(), '18');
    await user.clear(minute());
    await user.type(minute(), '30');
    expect(screen.getByTestId('bound')).toHaveTextContent('2026-11-09T07:05'); // not yet applied
    await user.click(within(panel()).getByRole('button', { name: 'Apply' }));
    expect(screen.getByTestId('bound')).toHaveTextContent('2026-11-12T18:30');
    expect(onchange).toHaveBeenCalledWith('2026-11-12T18:30');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
  });

  it('clamps out-of-range time input when applying', async () => {
    const user = userEvent.setup();
    render(DateTimeHarness, { initial: '2026-11-09T07:05' });
    await user.click(trigger());
    await user.clear(hour());
    await user.type(hour(), '99');
    await user.clear(minute());
    await user.type(minute(), '75');
    await user.click(within(panel()).getByRole('button', { name: 'Apply' }));
    expect(screen.getByTestId('bound')).toHaveTextContent('2026-11-09T23:59');
  });

  it('Escape closes without changing the value or reaching an outer handler', async () => {
    const user = userEvent.setup();
    const outer = vi.fn();
    window.addEventListener('keydown', outer);
    render(DateTimeHarness, { initial: '2026-11-09T07:05' });
    await user.click(trigger());
    await user.click(day('2026-11-12'));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByTestId('bound')).toHaveTextContent('2026-11-09T07:05');
    expect(outer).not.toHaveBeenCalled();
    window.removeEventListener('keydown', outer);
  });

  it('Clear empties the value unless required', async () => {
    const user = userEvent.setup();
    const { unmount } = render(DateTimeHarness, { initial: '2026-11-09T07:05' });
    await user.click(trigger());
    await user.click(within(panel()).getByRole('button', { name: 'Clear' }));
    expect(screen.getByTestId('bound')).toHaveTextContent(/^$/);
    unmount();
    render(DateTimeHarness, { initial: '2026-11-09T07:05', required: true });
    await user.click(trigger());
    expect(within(panel()).queryByRole('button', { name: 'Clear' })).not.toBeInTheDocument();
  });

  it('disables days after max and submits the value through a hidden input', async () => {
    const user = userEvent.setup();
    render(DateTimeHarness, { initial: '2026-11-09T07:05', max: '2026-11-20' });
    expect(new FormData(screen.getByTestId('form') as HTMLFormElement).get('anchor')).toBe(
      '2026-11-09T07:05',
    );
    await user.click(trigger());
    expect(day('2026-11-21')).toBeDisabled();
    expect(day('2026-11-20')).toBeEnabled();
  });

  it('moves through the grid with the arrow keys and picks with Enter', async () => {
    const user = userEvent.setup();
    render(DateTimeHarness, { initial: '2026-11-09T07:05' });
    await user.click(trigger());
    expect(day('2026-11-09')).toHaveFocus();
    await user.keyboard('{ArrowRight}{ArrowDown}{Enter}');
    expect(day('2026-11-17')).toHaveAttribute('aria-selected', 'true');
  });
});
