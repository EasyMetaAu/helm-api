import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(
  new URL("../routes/account/+page.svelte", import.meta.url),
  "utf8",
);

const meter = readFileSync(
  new URL("../lib/components/BudgetMeter.svelte", import.meta.url),
  "utf8",
);

describe("Portal account page", () => {
  it("is a canvas page of cards on the shared grid, full width", () => {
    expect(page).toContain("<Page");
    expect(page).toContain("canvas");
    expect(page).toContain("<CardGrid");
    expect(page).not.toContain("<Section");
    for (const banned of ["<dl", "max-w-", "mx-auto"]) {
      expect(page, banned).not.toContain(banned);
    }
  });

  it("groups the key, budget, permissions, recording and memory into their own cards", () => {
    for (const section of [
      "Key",
      "Your budget",
      "Permissions and limits",
      "Content recording",
      "Memory",
    ]) {
      expect(page).toContain(`<Card\n        title={$t("${section}")}`);
    }
    // The facts are rows of the shared FactGrid, not hand-built label/value pairs.
    expect(page).toContain("<FactGrid");
  });

  it("collapses the settings left at the default into one sentence", () => {
    expect(page).toContain("accountFacts");
    expect(page).toContain("facts.sentence");
  });

  it("shows the key's effective limits and content retention", () => {
    for (const field of [
      "request_content",
      "retention_days",
      "memory.mode",
      "memory.project_name",
    ]) {
      expect(page).toContain(field);
    }
    expect(page).toContain('$t("Kept {days} days"');
    expect(page).toContain('$t("Not set")');
  });

  it("links each section to where the person can act on it", () => {
    expect(page).toContain("/connect`");
    expect(page).toContain("/memory?settings=1`");
  });

  it("shows budgets as used / limit with a progress bar, backed by real usage data", () => {
    expect(page).toContain("getUsage");
    expect(page).toContain("<BudgetMeter");
    expect(meter).toContain("progress-track");
    expect(meter).toContain("progress-bar");
    expect(page).toContain("me.budget.spend_usd");
    expect(page).toContain("me.budget.tokens");
  });

  it("says in one sentence when nothing in the budget is limited", () => {
    expect(page).toContain("budget-unlimited");
    expect(page).toContain("Your key has no spend, token or request limit.");
  });
});
