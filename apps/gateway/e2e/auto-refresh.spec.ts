import { expect, type Page, type Route, test } from "@playwright/test";
import { ADMIN_PASSWORD, ADMIN_USER, basicHeader } from "./fixtures/admin.js";
import { mockPortal } from "./fixtures/portal-overview.js";

// Hold the next response across a real timer tick. Checking only after the request
// finishes would miss the flash and any component that unmounts and comes back.
async function nextTick(page: Page, pattern: string): Promise<Route> {
  let hold!: (route: Route) => void;
  const pending = new Promise<Route>((resolve) => {
    hold = resolve;
  });
  await page.route(pattern, hold, { times: 1 });
  await page.getByTestId("refresh-toggle").click();
  await page.getByTestId("refresh-interval-5").click();
  await page.clock.fastForward(5000);
  return pending;
}

async function mockAdmin(page: Page) {
  await page.setExtraHTTPHeaders({ Authorization: basicHeader(ADMIN_USER, ADMIN_PASSWORD) });
  await page.route("**/admin/api/**", (route) => route.fulfill({ json: {} }));
  await page.route("**/admin/api/stats?**", (route) => route.fulfill({ status: 503 }));
  await page.route("**/admin/api/keys", (route) => route.fulfill({ json: [] }));
  await page.route("**/admin/api/oauth/overview**", (route) =>
    route.fulfill({ json: { providers: [], quota: [] } }),
  );
  await page.route("**/admin/api/requests?**", (route) =>
    route.fulfill({ json: { items: [{ request_id: "r1" }], total: 1 } }),
  );
}

for (const app of ["admin", "portal"]) {
  test(`${app} keeps request rows mounted during auto-refresh and applies fresh data`, async ({
    page,
  }) => {
    await page.clock.install();
    if (app === "admin") await mockAdmin(page);
    else await mockPortal(page);
    await page.goto(`/${app}/requests`);
    const rows = page.getByTestId("request-row");
    await expect(rows.first()).toBeVisible();
    const original = await rows.first().elementHandle();
    const search = page.getByTestId("filter-model").first();
    await search.fill("unfinished");
    const route = await nextTick(page, `**/${app}/api/requests?**`);
    await expect(page.getByTestId("requests-loading")).toHaveCount(0, { timeout: 1000 });
    expect(await original.evaluate((row) => row.isConnected)).toBe(true);
    await route.fulfill({ json: { items: [], total: 0, page: 1, page_size: 50 } });
    await expect(rows).toHaveCount(0);
    await expect(search).toHaveValue("unfinished");
  });
}

test("portal overview keeps its full contrast during auto-refresh", async ({ page }) => {
  await page.clock.install();
  await mockPortal(page);
  await page.goto("/portal");
  const grid = page.getByTestId("overview-grid");
  await expect(grid).toBeVisible();
  const route = await nextTick(page, "**/portal/api/requests?**");
  await expect(grid.locator("..")).toHaveCSS("opacity", "1");
  await route.fallback();
});

test("admin overview keeps its attention line while secondary data loads", async ({ page }) => {
  await page.clock.install();
  await mockAdmin(page);
  await page.goto("/admin");
  const line = page.getByTestId("attention-calm");
  await expect(line).toBeVisible();
  const original = await line.elementHandle();
  const route = await nextTick(page, "**/admin/api/oauth/overview**");
  await page.clock.runFor(50);
  expect(await original.evaluate((el) => el.isConnected)).toBe(true);
  await route.fallback();
});
