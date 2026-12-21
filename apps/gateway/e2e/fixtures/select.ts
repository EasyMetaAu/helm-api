import type { Locator } from "@playwright/test";

// The admin <Select> is a combobox button + a listbox rendered in the top layer, not a
// native <select>, so `selectOption` does not apply. Open it, then click the option that
// carries the stored value. After a change, the trigger mirrors the value in `data-value`
// (use `toHaveAttribute("data-value", ...)` to assert it).
export async function chooseOption(trigger: Locator, value: string): Promise<void> {
  await trigger.click();
  await trigger
    .page()
    .getByRole("listbox")
    .locator(`[role="option"][data-value="${value}"]`)
    .click();
}
