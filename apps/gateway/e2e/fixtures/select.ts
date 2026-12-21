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

// The admin <DateTimePicker> is a trigger + a calendar/time panel in the top layer, not a
// `datetime-local` input, so `fill` does not apply. Open it, page back to the month of
// `value` (English UI: the month title is parsed) (`YYYY-MM-DDTHH:mm`, local), pick the day, set hour and minute, press Apply.
export async function chooseDateTime(trigger: Locator, value: string): Promise<void> {
  const [day, time] = value.split("T") as [string, string];
  const [hour, minute] = time.split(":") as [string, string];
  await trigger.click();
  const panel = trigger.page().getByRole("dialog", { name: "Choose date and time" });
  const target = panel.getByTestId(`day-${day}`);
  const [year, month] = day.split("-").map(Number) as [number, number];
  for (let guard = 0; guard < 120 && (await target.count()) === 0; guard++) {
    const shown = (await panel.getByRole("grid").getAttribute("aria-label")) ?? "";
    const shownDate = new Date(`${shown} 1`);
    const back = shownDate.getFullYear() * 12 + shownDate.getMonth() > year * 12 + month - 1;
    await panel
      .getByRole("button")
      .nth(back ? 0 : 1)
      .click();
  }
  await target.click();
  await panel.getByRole("textbox").nth(0).fill(hour);
  await panel.getByRole("textbox").nth(1).fill(minute);
  await panel.getByRole("button").last().click(); // Apply
}
