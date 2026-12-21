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
