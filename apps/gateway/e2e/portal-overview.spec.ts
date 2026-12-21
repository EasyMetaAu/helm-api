import { expect, test } from "@playwright/test";
import {
  checkLayout,
  LAYOUT_WIDTHS,
  measureChartsRow,
  measureLastTick,
} from "./fixtures/layout-budget.js";
import { mockPortal } from "./fixtures/portal-overview.js";

// The portal Overview (v2 template T1): a flat page with ONE number strip, the budget as a
// single line, the trend, tokens by model as a donut with ranked bars, the tables and the recent
// requests. The API is answered here, so the page is measured with every part filled.

test("portal overview: one strip, a budget line, ranked bars and every old number", async ({
  page,
}) => {
  await mockPortal(page);
  await page.goto("/portal/");

  const strip = page.locator("[data-ui=stat-strip]");
  await expect(strip).toHaveCount(1);
  for (const id of [
    "stat-requests",
    "stat-success",
    "stat-tokens",
    "stat-spend",
    "stat-latency",
    "stat-speed",
    "stat-cache",
  ]) {
    await expect(strip.getByTestId(id)).toBeVisible();
  }
  await expect(strip.getByTestId("stat-success")).toContainText("98%");
  await expect(strip.getByTestId("stat-errors-link")).toHaveAttribute("href", /status=error/);
  await expect(strip.getByTestId("stat-cache")).toContainText("75%");

  // The budget is one line under the strip, not a card.
  const budget = page.getByTestId("budget-card");
  await expect(budget).toContainText("$12.50");
  await expect(budget).toContainText("$50.00");
  await expect(page.getByTestId("budget-remaining")).toHaveText("$37.50");
  await expect(page.getByTestId("budget-reset")).toBeVisible();

  // Tokens by model: a donut beside the ranked list (the list is its legend); top five and
  // one Other row; the rest open in place while the donut keeps its six slices.
  const rows = page.getByTestId("model-share-row");
  const donut = page.getByTestId("model-donut");
  await expect(rows).toHaveCount(6);
  await expect(donut).toBeVisible();
  await expect(donut.locator("path")).toHaveCount(6);
  await expect(page.getByTestId("model-share-dot")).toHaveCount(6);
  await page.getByTestId("model-share-toggle").click();
  await expect(rows).toHaveCount(8);
  await expect(donut.locator("path")).toHaveCount(6);
  await expect(page.getByTestId("model-share-name").first()).toHaveText("provider/model-name-1");

  await expect(page.getByTestId("recent-requests")).toBeVisible();
  await expect(page.getByTestId("breakdown-card")).toBeVisible();
});

test("portal overview: the window lives in the URL and sits in the page header", async ({
  page,
}) => {
  await mockPortal(page);
  await page.goto("/portal/");
  const actions = page.getByTestId("page-header-actions");
  await expect(actions.getByTestId("range-7d")).toBeVisible();
  await actions.getByTestId("range-7d").click();
  await expect(page).toHaveURL(/[?&]range=7d/);
  await page.reload();
  await expect(page.getByTestId("page-header-actions").getByTestId("range-7d")).toBeVisible();
});

// The trend chart measures itself with a ResizeObserver, so for a moment after the window
// shrinks it still has its old, wide size. That moment must not widen the page: on a slow
// machine it lasted long enough for the layout check to catch it (html 1168>390).
test("portal overview: a chart that has not re-measured yet cannot widen the page", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const Real = window.ResizeObserver;
    const frozen = window as unknown as { __roFrozen?: boolean };
    window.ResizeObserver = class extends Real {
      constructor(callback: ResizeObserverCallback) {
        super((entries, observer) => {
          if (!frozen.__roFrozen) callback(entries, observer);
        });
      }
    };
  });
  await mockPortal(page);
  await page.goto("/portal/");
  await expect(page.getByTestId("token-trend")).toBeVisible();
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    (window as unknown as { __roFrozen?: boolean }).__roFrozen = true;
  });
  await page.setViewportSize({ width: 390, height: 900 });
  expect(await checkLayout(page)).toEqual([]);
});

test("portal overview stays within the layout budget at every width", async ({ page }) => {
  await mockPortal(page);
  await page.goto("/portal/");
  await expect(page.locator("[data-ui=page]")).toBeVisible();
  await expect(page.getByTestId("recent-requests")).toBeVisible();
  for (const width of [...LAYOUT_WIDTHS, 1920, 2560]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await checkLayout(page), `${width}px`).toEqual([]);
  }
});

// The trend and tokens by model are one SectionRow: stacked on a laptop, side by side (about
// 3 : 2, tops aligned, nothing left empty) on a wide page. The chart keeps its height.
test("portal overview: trend and model share share a row on a wide page, stack below it", async ({
  page,
}) => {
  await mockPortal(page);
  await page.goto("/portal/");
  await expect(page.getByTestId("model-donut")).toBeVisible();
  for (const width of [390, 1440, 1920, 2560, 3440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(200);
    const { trend, share, chart } = await measureChartsRow(page);
    const label = `${width}px`;
    expect(chart.height, label).toBeGreaterThan(150);
    // the last x-axis label is drawn whole, inside the chart box
    const tick = await measureLastTick(page);
    expect(tick.labelRight, `${label} last tick "${tick.text}"`).toBeLessThanOrEqual(
      tick.boxRight + 0.5,
    );
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, label).toBeLessThanOrEqual(0);
    if (width >= 1920) {
      expect(Math.abs(trend.top - share.top), label).toBeLessThanOrEqual(2);
      expect(share.left, label).toBeGreaterThanOrEqual(trend.right);
      const ratio = trend.width / share.width;
      expect(ratio, label).toBeGreaterThan(1.3);
      expect(ratio, label).toBeLessThan(1.7);
      expect(share.right, label).toBeGreaterThan(width * 0.9);
    } else {
      expect(share.top, label).toBeGreaterThanOrEqual(trend.top + trend.height - 2);
      expect(Math.abs(share.left - trend.left), label).toBeLessThanOrEqual(1);
    }
  }
});
