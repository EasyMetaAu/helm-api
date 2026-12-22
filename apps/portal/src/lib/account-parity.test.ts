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

describe("Portal account page (the admin key page, read only)", () => {
  it("is a canvas page of cards on the shared grid, full width", () => {
    expect(page).toContain("<Page");
    expect(page).toContain("canvas");
    expect(page).toContain("<CardGrid");
    expect(page).not.toMatch(/<Section[\s>]/);
    for (const banned of ["<dl", "max-w-", "mx-auto"]) {
      expect(page, banned).not.toContain(banned);
    }
  });

  it("heads the page like the admin: mono prefix, status dot, type badge, one quiet read-only line", () => {
    expect(page).toContain('title={$t("My key")}');
    expect(page).toContain("{me.key_prefix}");
    expect(page).toContain("status-dot status-dot-success");
    expect(page).toContain("badge-neutral");
    expect(page).toContain(
      "These settings are managed by your administrator. Contact them to change anything.",
    );
  });

  it("keeps its sections in the URL through the shared section bar", () => {
    expect(page).toContain("<SectionNav");
    expect(page).toContain("pushState(");
    expect(page).toContain("replaceState(");
    expect(page).toContain("parseAccountQuery");
    for (const id of ['id="overview"', 'id="usage"', 'id="memory"', 'id="requests"']) {
      expect(page, id).toContain(id);
    }
  });

  it("shows the key's access, content and memory as rows of the shared FactGrid", () => {
    expect(page).toContain("accessRows(");
    expect(page).toContain("contentText(");
    expect(page).toContain("memoryModeText(");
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

  it("says in one line when nothing is limited", () => {
    expect(page).toContain("budget-unlimited");
    expect(page).toContain("All limits follow the system default (no limit).");
  });

  it("lists this key's requests with the shared rows, loaded as you scroll, with a way to all of them", () => {
    expect(page).toContain("<PortalRequestRows");
    expect(page).toContain("createPagedLoader");
    expect(page).toContain("<InfiniteSentinel");
    expect(page).toContain('testid="view-all-requests"');
  });
});
