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
// `datetime-local` input, so `fill` does not apply. Open it, page to the month of `value`
// (`YYYY-MM-DDTHH:mm`, local), pick the day, set hour and minute, press Apply. Every hook
// is a data attribute (`data-month`, `data-testid`), so it works in any UI language.
export async function chooseDateTime(trigger: Locator, value: string): Promise<void> {
  const [day, time] = value.split("T") as [string, string];
  const [hour, minute] = time.split(":") as [string, string];
  const wanted = day.slice(0, 7);
  await trigger.click();
  const panel = trigger
    .page()
    .locator('[role="dialog"][popover]')
    .filter({
      has: trigger.page().getByTestId("datetime-apply"),
    });
  const grid = panel.getByRole("grid");
  for (let guard = 0; guard < 240; guard++) {
    const shown = (await grid.getAttribute("data-month")) ?? wanted;
    if (shown === wanted) break;
    await panel.getByTestId(shown > wanted ? "datetime-prev" : "datetime-next").click();
  }
  await panel.getByTestId(`day-${day}`).click();
  await panel.getByTestId("datetime-hour").fill(hour);
  await panel.getByTestId("datetime-minute").fill(minute);
  await panel.getByTestId("datetime-apply").click();
}
