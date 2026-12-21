import { screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';

// Test helpers for the @helm/ui <Select> (a combobox button + a listbox in the top layer),
// which replaced the native <select>.

/** Open the select, then click the option carrying this stored value (data-value). */
export async function chooseValue(trigger: HTMLElement, value: string): Promise<void> {
  const user = userEvent.setup();
  await user.click(trigger);
  const listbox = await screen.findByRole('listbox');
  const option = within(listbox)
    .getAllByRole('option')
    .find((o) => o.getAttribute('data-value') === value);
  if (!option) throw new Error(`No option with value "${value}" in the open listbox`);
  await user.click(option);
}

/** Open the select, then click the option with this visible label. */
export async function chooseLabel(trigger: HTMLElement, label: string | RegExp): Promise<void> {
  const user = userEvent.setup();
  await user.click(trigger);
  const listbox = await screen.findByRole('listbox');
  await user.click(within(listbox).getByRole('option', { name: label }));
}

/** The stored values and visible labels of every option (opens, reads, closes). */
export async function readOptions(
  trigger: HTMLElement,
): Promise<{ value: string; label: string; disabled: boolean }[]> {
  const user = userEvent.setup();
  await user.click(trigger);
  const listbox = await screen.findByRole('listbox');
  const options = within(listbox)
    .getAllByRole('option')
    .map((o) => ({
      value: o.getAttribute('data-value') ?? '',
      label: o.textContent?.trim() ?? '',
      disabled: o.getAttribute('aria-disabled') === 'true',
    }));
  await user.keyboard('{Escape}');
  return options;
}

/** The visible text of the selected option. */
export function shownLabel(trigger: HTMLElement): string {
  return trigger.textContent?.trim() ?? '';
}

/** Open a DateTimeField, pick the day (paging back to its month), set the time and Apply. */
export async function chooseDateTime(trigger: HTMLElement, value: string): Promise<void> {
  const user = userEvent.setup();
  const [day, time] = value.split('T') as [string, string];
  const [hour, minute] = time.split(':') as [string, string];
  await user.click(trigger);
  const panel = await screen.findByRole('dialog', { name: 'Choose date and time' });
  const [year, month] = day.split('-').map(Number) as [number, number];
  for (let guard = 0; guard < 120 && !within(panel).queryByTestId(`day-${day}`); guard++) {
    const shown = within(panel).getByRole('grid').getAttribute('aria-label') ?? '';
    const shownDate = new Date(`${shown} 1`);
    const back = shownDate.getFullYear() * 12 + shownDate.getMonth() > year * 12 + month - 1;
    await user.click(within(panel).getByRole('button', { name: back ? 'Previous month' : 'Next month' }));
  }
  await user.click(within(panel).getByTestId(`day-${day}`));
  await user.clear(within(panel).getByRole('textbox', { name: 'Hour' }));
  await user.type(within(panel).getByRole('textbox', { name: 'Hour' }), hour);
  await user.clear(within(panel).getByRole('textbox', { name: 'Minute' }));
  await user.type(within(panel).getByRole('textbox', { name: 'Minute' }), minute);
  await user.click(within(panel).getByRole('button', { name: 'Apply' }));
}
