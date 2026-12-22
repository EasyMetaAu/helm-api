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
    expect(page).not.toContain("<Section");
    expect(page).not.toContain("<SectionRow");
  });

  it("the request detail stays on the canvas", () => {
    expect(markup("./components/RequestDetailView.svelte")).toMatch(/<Page[^>]*\bcanvas\b/);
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

  it("lists the recent requests as rows inside a card that owns its edges", () => {
    expect(page).toMatch(/<Card[\s\S]{0,300}padding=\{recent\.length === 0 \? "md" : "none"\}[\s\S]{0,80}testid="recent-requests"/);
    expect(page).toContain("<RequestsTable");
  });
});

describe("request rows", () => {
  const rows = read("./components/RequestsTable.svelte");

  it("use the v3 row recipe with client and provider icons", () => {
    expect(rows).toContain('class="recent-list"');
    expect(rows).toContain('class="recent-row"');
    expect(rows).toContain('<BrandIcon kind="client"');
    expect(rows).toContain('<BrandIcon kind="provider"');
    expect(rows).toContain("recent-arrow");
    expect(rows).toContain("recent-chevron");
  });

  it("take the client from the recorded client_kind and show nothing when it is unknown", () => {
    expect(rows).toContain("clientKindIcon(row.client_kind)");
    expect(rows).toContain("clientKindLabel(row.client_kind");
    expect(rows).toMatch(/\{#if clientName\}/);
  });

  it("open on a click anywhere and on Enter", () => {
    expect(rows).toContain("onclick={(e) => onRowClick(e, row)}");
    expect(rows).toContain('event.key === "Enter"');
    expect(rows).toContain('tabindex="0"');
  });

  it("keep every recorded value: decision layer, speed, cache hit, session and requested model", () => {
    for (const id of [
      "decided-by",
      "cell-tps",
      "cell-cache",
      "cell-serving",
      "cell-cost",
      "cell-performance",
      "lane-chip",
      "cell-short-id",
    ]) {
      expect(rows, id).toContain(`data-testid="${id}"`);
    }
    expect(rows).toContain("requestedModel(row)");
  });
});

describe("requests", () => {
  const page = markup("../routes/requests/+page.svelte");

  it("keeps one toolbar and loads rows as you scroll, inside one list card", () => {
    expect(page.match(/<Toolbar\b/g)).toHaveLength(1);
    expect(page).toContain("<InfiniteSentinel");
    expect(page).toMatch(/<Card[^>]*padding="none"[^>]*testid="requests-card"/);
    expect(page).toContain("<RequestsTable");
  });
});

describe("account", () => {
  const page = markup("../routes/account/+page.svelte");

  it("is five compact cards", () => {
    for (const id of ["key-card", "budget-card", "limits-card", "recording-card", "memory-card"]) {
      expect(page).toMatch(new RegExp(`<Card[^>]*testid="${id}"`));
    }
    expect(page).toContain("<BudgetMeter");
    expect(page).toContain("<FactGrid");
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

  it("is cards: status with the numbers, reflections, facts; never a list | detail split", () => {
    for (const id of ["memory-status-strip", "memory-reflections", "memory-facts"]) {
      expect(page).toContain(`testid="${id}"`);
    }
    expect(page).toContain('variant="cells"');
    expect(page).toContain("<DataTable");
    expect(page).not.toMatch(/(?:col|row)-span-/);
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
  const layout = read("../routes/+layout.svelte");

  it("keeps a light top bar over the grey canvas", () => {
    expect(layout).toContain("border-b border-border");
    expect(layout).toContain("bg-surface-canvas");
    expect(layout).toContain('data-testid="bottom-tab-bar"');
  });
});
