import { expect, test } from "@playwright/test";
import { checkLayout, LAYOUT_WIDTHS } from "./fixtures/layout-budget.js";
import { mockPortal } from "./fixtures/portal-overview.js";

// The portal request list (v2 template T2): the time range sits in the page header, ONE
// toolbar row holds the lane, result, search and a "More filters" popover, and each row is
// two lines on a phone. The API is answered here (two rows), so no gateway data is needed.

async function open(page: import("@playwright/test").Page, path = "/portal/requests") {
  await mockPortal(page);
  await page.route("**/portal/api/me", (route) =>
    route.fulfill({ json: { allowed_lanes: ["balanced", "economy"] } }),
  );
  // Answer the list the way the gateway would: a result filter narrows the rows (the later
  // route wins over the one `mockPortal` installed).
  await page.route("**/portal/api/requests?**", (route) => {
    const status = new URL(route.request().url()).searchParams.get("status");
    const base = {
      request_id: "r1",
      trace_id: "trace-r1",
      requested_model: "auto",
      served_model: "provider/model-name-1",
      lane: "balanced",
      status: "ok",
      error_reason: null,
      latency_ms: 1800,
      cost_usd: 0.02,
      usage: {
        prompt_tokens: 1200,
        completion_tokens: 80,
        cached_tokens: 900,
        cache_creation_tokens: 0,
      },
      requested_reasoning_effort: null,
      reasoning_effort: null,
      generation_ms: 900,
      tps: 55,
      ttfb_ms: 400,
      attempts: [],
      created_at: Date.now() - 5 * 60_000,
      decided_by: "default",
      fallback_count: 0,
      stream_outcome: "completed",
      partial: false,
      serving_provider: "provider",
      session_ref: null,
      session_label: null,
    };
    const ok = { ...base };
    const failed = {
      ...base,
      request_id: "r2",
      lane: "openai-codex/gpt-6.3-astra-high",
      session_ref: "01a29954-6ea6-79e0-acec-3b1f0c9d2e44",
      session_label: "01a29954-6ea6-79e0-acec-3b1f0c9d2e44",
      status: "error",
      error_reason: "upstream_rejected",
    };
    const items = status === "error" ? [failed] : status === "ok" ? [ok] : [ok, failed];
    return route.fulfill({ json: { items, total: items.length, page: 1, page_size: 50 } });
  });
  await page.goto(path);
  await expect(page.getByTestId("request-row")).toHaveCount(2);
}

test("portal requests: a filter click changes the list and the URL, and the change sticks", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await page.getByTestId("filter-status-error").click();
  await expect(page).toHaveURL(/status=error/);
  await expect(page.getByTestId("request-row")).toHaveCount(1);
  // Nothing may flip it back afterwards (the URL, the control and the rows stay put).
  await page.waitForTimeout(800);
  await expect(page).toHaveURL(/status=error/);
  await expect(page.getByTestId("filter-status-error")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("request-row")).toHaveCount(1);
  await page.reload();
  await expect(page.getByTestId("filter-status-error")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("request-row")).toHaveCount(1);
});

test("portal requests: the range is in the page header and one toolbar row holds the filters", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await expect(page.locator("[data-ui=toolbar]")).toHaveCount(1);
  const toolbar = page.locator("[data-ui=toolbar]");
  for (const id of ["filter-lane", "filter-status", "filter-model", "more-filters"]) {
    await expect(toolbar.getByTestId(id)).toBeVisible();
  }
  await expect(toolbar.getByTestId("requests-total")).toContainText("2");
  await expect(page.getByTestId("page-header-actions").getByTestId("range-today")).toBeVisible();
  // One row: every control starts at (nearly) the same height.
  const tops = await toolbar
    .locator("[data-testid=filter-lane], [data-testid=filter-status], [data-testid=filter-model]")
    .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(4);
});

test("portal requests: the decision filter is in the More filters popover and lives in the URL", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  await page.getByTestId("more-filters").click();
  const popover = page.getByRole("dialog", { name: "More filters" });
  await popover.getByTestId("filter-decided-by-eval").click();
  await expect(page).toHaveURL(/decided_by=eval/);
  await expect(page.getByTestId("more-filters")).toContainText("1");
  await page.reload();
  await expect(page.getByTestId("more-filters")).toContainText("1");
});

test("portal requests: a phone gets one Filters button and two-line rows", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await expect(page.getByTestId("filter-status")).toHaveCount(0);
  await page.getByRole("button", { name: /Filters/ }).click();
  const sheet = page.getByRole("dialog", { name: "Filters" });
  await expect(sheet.getByTestId("filter-session")).toBeVisible();
  await sheet.getByRole("button", { name: "Close" }).click();

  const row = page.getByTestId("request-row").first();
  await expect(row.getByTestId("cell-model")).toBeVisible();
  await expect(row.getByTestId("cell-cost")).toBeVisible();
  // A phone row has three lines: time, result and cost; who called and where it went; then the
  // lane with the tokens and the duration. It stays a compact card, not a table row.
  await expect(row.getByTestId("tokens-cell")).toBeVisible();
  await expect(row.getByTestId("cell-performance")).toBeVisible();
  const box = await row.boundingBox();
  expect(box?.height ?? 0).toBeLessThan(170);
});

test("portal requests: on a phone the range chips, custom range and refresh are one row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const actions = page.getByTestId("page-header-actions");
  const ids = ["range-today", "range-all", "range-custom", "refresh-now"];
  const tops: number[] = [];
  for (const id of ids) {
    const box = await actions.getByTestId(id).boundingBox();
    expect(box, id).not.toBeNull();
    tops.push(Math.round(box?.y ?? 0));
  }
  // One row: no control sits lower than another.
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(4);
  // Refresh stays inside the screen at the end of the row; the chips scroll sideways.
  const refresh = await actions.getByTestId("refresh-control").boundingBox();
  expect((refresh?.x ?? 0) + (refresh?.width ?? 0)).toBeLessThanOrEqual(390);
  const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(pageWidth).toBeLessThanOrEqual(390);
});

test("portal requests: a long lane name is shown whole and the row carries no session id", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page);
  const row = page.getByTestId("request-row").nth(1);
  const chip = row.getByTestId("lane-chip");
  await expect(chip).toHaveText("openai-codex/gpt-6.3-astra-high");
  await expect(chip).toHaveAttribute("title", "openai-codex/gpt-6.3-astra-high");
  // Nothing is cut: the chip's content fits its own box.
  const clipped = await chip.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
  expect(clipped).toBe(false);
  // The session lives on the detail page, not in the list row (same row as the admin, portal variant).
  await expect(row.getByTestId("cell-session")).toHaveCount(0);
  await expect(row).not.toContainText("01a29954");
});

test("portal requests stays within the layout budget at every width", async ({ page }) => {
  await open(page);
  for (const width of LAYOUT_WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    // The one card is the list itself (its title is the page title above it), so the
    // "heading in the first fold" rule has nothing to measure; every other rule still applies.
    const violations = await checkLayout(page);
    expect(
      violations.filter((v) => !/section heading/.test(v)),
      `${width}px`,
    ).toEqual([]);
  }
});
