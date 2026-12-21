import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(
  new URL("../routes/account/+page.svelte", import.meta.url),
  "utf8",
);

describe("Portal account page", () => {
  it("shows the key's effective limits and content retention in the details list", () => {
    for (const field of [
      "concurrency_limit",
      "allow_custom_model",
      "allow_fast_mode",
      "request_content",
      "retention_days",
    ]) {
      expect(page).toContain(field);
    }
    expect(page).toContain('$t("No limit")');
    expect(page).toContain('$t("Kept {days} days"');
    expect(page).toContain('$t("Not set")');
  });

  it("fills the window: key and access on the left, budget and memory on the right", () => {
    expect(page).not.toContain("max-w-3xl");
    expect(page).toContain("<dl");
    // Plan 4.9: about 7/12 for the key, 5/12 for the budget and memory, chosen by the
    // page's own width (container query), so no half of a wide screen sits empty.
    expect(page).toContain("@container");
    expect(page).toContain("@min-[64rem]:grid-cols-12");
    expect(page).toContain("@min-[64rem]:col-span-7");
    expect(page).toContain("@min-[64rem]:col-span-5");
    // The label sits right next to its value, not a screen-width away from it.
    expect(page).toContain("grid-cols-[minmax(7rem,12rem)_minmax(0,1fr)]");
    // The long list is grouped into readable sections.
    for (const section of ["Access", "Limits", "Content recording"]) {
      expect(page).toContain(`$t("${section}")`);
    }
  });

  it("sets only the non-default values apart", () => {
    expect(page).toContain("accountHighlights");
    expect(page).toContain("font-medium text-ink-strong");
  });

  it("links each card to where the person can act on it", () => {
    expect(page).toContain("/connect`");
    expect(page).toContain("/memory?settings=1`");
  });

  it("shows budgets as used / limit with a progress bar, backed by real usage data", () => {
    expect(page).toContain("getUsage");
    expect(page).toContain("progress-track");
    expect(page).toContain("progress-bar");
    expect(page).toContain("me.budget.spend_usd");
    expect(page).toContain("me.budget.tokens");
  });
});
