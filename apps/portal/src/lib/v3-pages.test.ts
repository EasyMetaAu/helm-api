import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// v3 rollout for the key-holder portal: every page sits on the grey canvas and is built from
// `Card`s on a 12-column `CardGrid`, the same system as the admin overview and provider page.
// These are source scans (the pages are client routes that need the whole app to render), so
// they pin the structure the screenshots were accepted on.
const read = (path: string) => readFileSync(join(__dirname, path), "utf8");
const markup = (path: string) => read(path).split("</script>").pop() ?? "";

const PAGES = {
  overview: "../routes/+page.svelte",
  requests: "../routes/requests/+page.svelte",
  account: "../routes/account/+page.svelte",
  connect: "../routes/connect/+page.svelte",
  memory: "../routes/memory/+page.svelte",
};

describe("portal pages are v3 canvas pages", () => {
  it.each(Object.entries(PAGES))("%s: Page canvas, Cards on a CardGrid, no flat Sections", (_name, path) => {
    const page = markup(path);
    expect(page).toMatch(/<Page[^>]*\bcanvas\b/);
    expect(page).toContain("<CardGrid");
    expect(page).toContain("<Card");
    expect(page).not.toMatch(/<Section[\s>]/);
    expect(page).not.toMatch(/<SectionRow[\s>]/);
  });

  it("the request detail stays on the canvas", () => {
    expect(markup("../../../../packages/ui/src/request-detail/RequestDetailView.svelte")).toMatch(/<Page[^>]*\bcanvas\b/);
  });

  it.each(Object.entries(PAGES))("%s: no page max-width and no raw text sizes", (_name, path) => {
    const page = markup(path);
    // The page stays full width: width is spent by placing cards, never by capping the page.
    expect(page).not.toContain("mx-auto");
    expect(page.match(/<Page\b[^>]*>/)?.[0]).not.toContain("max-w");
    expect(page).not.toMatch(/(?<![-\w])max-w-(?:screen|7xl|6xl|5xl|4xl|3xl)/);
    expect(page).not.toMatch(/(?<![-\w])text-(?:xs|sm|base|lg|xl)(?![-\w])/);
  });
});

describe("overview", () => {
  const page = markup("../routes/+page.svelte");

  it("has the admin page head: a description, the shared attention line, and no unlimited-budget strip", () => {
    expect(page).toContain('description={$t("Your usage and recent requests of this key.")}');
    expect(page).toContain("<AttentionLine");
    expect(read("../routes/+page.svelte")).toContain("budgetAttention(");
    expect(page).not.toContain("budget-unlimited");
    expect(page).not.toContain("footer={hasLimits");
  });

  it("shows the numbers as ONE cells card and the window as a segmented control", () => {
    expect(page).toMatch(/<Card[^>]*padding="none"[^>]*testid="usage-summary"/);
    expect(page).toContain('variant="cells"');
    expect(page.match(/<StatStrip/g)).toHaveLength(1);
    expect(page).toContain('variant="segmented"');
  });

  it("pairs the trend (8) with tokens by model (4) and keeps the budget and breakdown as cards", () => {
    expect(page).toMatch(/title=\{\$t\("Token usage over time"\)\}[\s\S]{0,200}lg: 8/);
    expect(page).toMatch(/title=\{\$t\("Tokens by model"\)\}[\s\S]{0,120}lg: 4/);
    for (const id of ["budget-card", "breakdown-card", "recent-requests", "trend-card", "model-share-card"]) {
      expect(page).toContain(`testid="${id}"`);
    }
  });

  it("shows each model of the breakdown as one compact row on a narrow card (not a stack of labelled lines)", () => {
    expect(page).toContain('data-testid="breakdown-compact"');
    // The full table is for cards wide enough to hold it; the compact list is its phone form.
    expect(page).toMatch(/breakdown-compact[\s\S]{0,300}@min-\[40rem\]:hidden/);
    expect(page).toMatch(/@max-\[40rem\]:hidden|hidden @min-\[40rem\]:block/);
    expect(page).toContain("breakdown-share-bar");
  });

  it("lists the recent requests as rows inside a card that owns its edges", () => {
    expect(page).toMatch(/<Card[\s\S]{0,300}padding=\{recent\.length === 0 \? "md" : "none"\}[\s\S]{0,80}testid="recent-requests"/);
    expect(page).toContain("<PortalRequestRows");
  });
});

describe("request rows", () => {
  const rows = readFileSync(
    new URL("../../../../packages/ui/src/request/RequestRows.svelte", import.meta.url),
    "utf8",
  );

  it("use the v3 row recipe with client and provider icons", () => {
    expect(rows).toContain('class="recent-list"');
    expect(rows).toContain('class="recent-row"');
    expect(rows).toContain('<BrandIcon kind="client"');
    expect(rows).toContain('<BrandIcon kind="provider"');
    expect(rows).toContain("recent-arrow");
    expect(rows).toContain("recent-chevron");
  });

  it("show the who cell only when the row carries a client", () => {
    expect(rows).toMatch(/\{#if showKey && r\.who\}/);
  });

  it("open on a click anywhere and on Enter", () => {
    expect(rows).toContain("onclick={(e) => onRowClick(e, r)}");
    expect(rows).toContain("event.key === 'Enter'");
    expect(rows).toContain('tabindex="0"');
  });

  it("keep every recorded value: decision layer, speed, cache hit, cost and short id", () => {
    for (const id of [
      "decided-by",
      "cell-tps",
      "cell-cache",
      "cell-cost",
      "cell-performance",
      "lane-chip",
      "cell-short-id",
    ]) {
      expect(rows, id).toContain(`data-testid="${id}"`);
    }
  });
});

describe("requests", () => {
  const page = markup("../routes/requests/+page.svelte");

  it("keeps one toolbar and loads rows as you scroll, inside one list card", () => {
    expect(page.match(/<Toolbar\b/g)).toHaveLength(1);
    expect(page).toContain("<InfiniteSentinel");
    expect(page).toMatch(/<Card[^>]*padding="none"[^>]*testid="requests-card"/);
    expect(page).toContain("<PortalRequestRows");
  });
});

describe("account", () => {
  const page = markup("../routes/account/+page.svelte");

  it("is the admin key page as cards, in the admin order", () => {
    const ids = [
      "account-today",
      "account-access",
      "account-content",
      "account-limits",
      "account-usage",
      "trend-card",
      "model-share-card",
      "account-memory",
      "account-requests",
    ];
    const order = ids.map((id) => page.indexOf(`testid="${id}"`));
    for (const index of order) expect(index).toBeGreaterThan(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(page).toContain("<BudgetMeter");
    expect(page).toContain("<FactGrid");
    expect(page).toContain("<SectionNav");
  });

  it("puts the three groups of settings side by side like the admin (6 + 6, or 4 + 4 + 4)", () => {
    const span = (id: string) =>
      page.match(new RegExp(`span=\\{\\{([^}]*)\\}\\}[\\s\\S]{0,40}testid="${id}"`))?.[1] ?? "";
    expect(span("account-access")).toMatch(/lg: 6, xl: 4/);
    expect(span("account-content")).toMatch(/lg: 6, xl: 4/);
    expect(span("account-limits")).toMatch(/xl: 4/);
  });

  it("is read only: no edit, disable or rotate controls", () => {
    for (const word of ["btn-primary", "Rotate", "Disable", "Edit"]) {
      expect(page, word).not.toContain(word);
    }
  });
});

describe("connect", () => {
  const page = markup("../routes/connect/+page.svelte");

  it("keeps the three vertical steps as three cards", () => {
    const steps = ["1. Choose a client", "2. Apply the configuration", "3. Test and verify"];
    const at = steps.map((step) => page.indexOf(`title={$t("${step}")}`));
    for (const index of at) expect(index).toBeGreaterThan(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    for (const id of ["connect-step-client", "connect-step-config", "connect-step-verify"]) {
      expect(page).toMatch(new RegExp(`<Card[^>]*testid="${id}"`));
    }
  });

  it("draws each client choice with its logo", () => {
    expect(page).toContain('<BrandIcon kind="client"');
    expect(page).toContain("data-testid={`client-${ct.id}`}");
  });
});

describe("memory", () => {
  const page = markup("../routes/memory/+page.svelte");

  const source = read("../routes/memory/+page.svelte");

  it("is cards in reading order: the switch with the numbers, the summary, the search, then the facts (the facts list scrolls without end, so nothing may follow it); never a list | detail split", () => {
    const order = [
      'testid="memory-status-card"',
      "<MemorySummaryCard",
      'testid="evidence-search"',
      'testid="memory-facts"',
    ].map((marker) => page.indexOf(marker));
    for (const at of order) expect(at).toBeGreaterThan(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(page).toContain('data-testid="memory-status-strip"');
    expect(page).toContain("<MemoryStats");
    expect(page).toContain("<MemoryFactsTable");
    expect(page).not.toMatch(/(?:col|row)-span-/);
  });

  it("counts the facts next to the title only while the list is narrowed (the numbers card has the total)", () => {
    expect(page).toMatch(/title=\{\$t\("Remembered facts"\)\}[\s\S]{0,200}meta=\{factsMeta\}/);
    expect(source).toMatch(/\$t\("Found \{count\}", \{ count: num\(total\) \}\)/);
    expect(source).toMatch(/narrowed && !loading/);
    expect(page).not.toMatch(/meta=\{formatCount\(/);
  });

  it("gives every card the full row; the shared table shows short lines on a narrow frame", () => {
    // No span on the cards: each takes the whole row, so nothing sits beside the tall table.
    expect(page).not.toMatch(/span=\{\{/);
  });
});

describe("sign-in", () => {
  const page = markup("../routes/login/+page.svelte");

  it("is one centred card on the canvas", () => {
    expect(page).toContain("<Card");
    expect(page).toContain("bg-surface-canvas");
    expect(page).toContain('data-testid="login-submit"');
  });
});

describe("shell", () => {
  const layout =
    read("../../../../packages/ui/src/shell/AppShell.svelte") +
    read("../../../../packages/ui/src/shell/AppTopBar.svelte") +
    read("../../../../packages/ui/src/shell/BottomTabBar.svelte");

  it("keeps a light top bar over the grey canvas", () => {
    expect(layout).toContain("border-b border-border");
    expect(layout).toContain("bg-surface-canvas");
    expect(layout).toContain('data-testid="bottom-tab-bar"');
  });
});
