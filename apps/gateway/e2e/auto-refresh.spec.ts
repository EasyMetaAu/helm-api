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

// Both memory pages show numbers, a summary and a long facts table. A tick must swap the data
// inside them: the same elements stay, the scrolled-in rows stay, no grey shapes come back.
for (const app of ["admin", "portal"]) {
  test(`${app} memory swaps its data in place during auto-refresh`, async ({ page }) => {
    await page.clock.install();
    const at = "2026-12-23T10:00:00.000Z";
    let version = "old";
    const stats = () => ({
      generatedAt: at,
      storage: {
        threads: 5,
        messages: 9,
        observations: 1,
        facts: 60,
        activeFacts: version === "old" ? 60 : 61,
        reflections: 1,
        activeReflections: 1,
      },
      queue: {
        pending: 0,
        running: 0,
        done: 1,
        failed: 0,
        open: 0,
        staleRunning: 0,
        oldestPendingAt: null,
        oldestRunningAt: null,
        newestDoneAt: at,
        newestFailedAt: null,
        byType: [],
      },
      activity: {
        lastMessageAt: at,
        lastObservationAt: at,
        lastFactUpdatedAt: at,
        lastReflectionUpdatedAt: at,
      },
    });
    const facts = (offset: number, limit: number) =>
      Array.from({ length: Math.max(0, Math.min(limit, 60 - offset)) }, (_, i) => ({
        id: `f${offset + i}`,
        subjectKey: `subject_${offset + i}`,
        subject: `subject_${offset + i}`,
        factText: `${version} fact ${offset + i}`,
        text: `${version} fact ${offset + i}`,
        importance: 0.5,
        status: "active",
        createdAt: at,
        updatedAt: at,
      }));
    const summary = () => ({
      id: "r1",
      reflectionText: `${version} summary`,
      text: `${version} summary`,
      version: 1,
      status: "active",
      updatedAt: at,
    });
    // The first read of the refresh is held here, so the page can be looked at mid-refresh.
    let hold: Promise<void> | null = null;
    if (app === "admin") {
      await mockAdmin(page);
      await page.route("**/admin/api/memory/**", async (route) => {
        await hold;
        const url = new URL(route.request().url());
        const limit = Number(url.searchParams.get("limit") ?? 50);
        const offset = Number(url.searchParams.get("offset") ?? 0);
        if (url.pathname.endsWith("/stats")) return route.fulfill({ json: stats() });
        if (url.pathname.endsWith("/facts"))
          return route.fulfill({ json: { rows: facts(offset, limit), total: 60 } });
        if (url.pathname.endsWith("/reflections"))
          return route.fulfill({ json: { rows: [summary()], total: 1 } });
        return route.fulfill({ json: { rows: [], total: 0 } });
      });
      await page.goto("/admin/memory?scope=acct%7Cproj%7C%7C");
    } else {
      await mockPortal(page);
      await page.route("**/portal/api/me", (route) =>
        route.fulfill({
          json: {
            role: "user",
            key_id: "k1",
            key_prefix: "helm_live_ab12",
            name: "My key",
            memory: { mode: "inject", project_id: "p", project_name: null, thread_source: "auto" },
          },
        }),
      );
      await page.route("**/portal/api/memory/stats", async (route) => {
        await hold;
        return route.fulfill({ json: stats() });
      });
      await page.route("**/mcp", async (route) => {
        await hold;
        const args = route.request().postDataJSON().params.arguments;
        const result =
          args.type === "fact"
            ? { total: 60, facts: facts(args.offset ?? 0, args.limit ?? 100) }
            : { total: 1, reflections: [summary()] };
        return route.fulfill({
          json: {
            jsonrpc: "2.0",
            id: 1,
            result: { content: [{ type: "text", text: JSON.stringify(result) }] },
          },
        });
      });
      await page.goto("/portal/memory");
    }

    const rows = page.getByTestId("fact-row");
    await expect(rows).toHaveCount(25);
    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(50);
    await expect(page.getByText("old summary")).toBeVisible();
    const row = await rows.nth(30).elementHandle();
    const strip = await page
      .getByTestId(app === "admin" ? "memory-stat-strip" : "memory-stats")
      .elementHandle();

    let release!: () => void;
    hold = new Promise((resolve) => {
      release = resolve;
    });
    version = "new";
    await page.getByTestId("refresh-toggle").click();
    await page.getByTestId("refresh-interval-5").click();
    const read = page.waitForRequest((r) => /memory\/stats/.test(r.url()));
    await page.clock.fastForward(5000);
    await read;
    await page.clock.runFor(50);
    await expect(rows).toHaveCount(50, { timeout: 1000 });
    await expect(page.getByText("old summary")).toBeAttached({ timeout: 1000 });
    expect(await strip?.evaluate((el) => el.isConnected)).toBe(true);

    release();
    await expect(page.getByText("new summary")).toBeAttached();
    await expect(rows.nth(30)).toContainText("new fact 30");
    await expect(rows).toHaveCount(50);
    expect(await row?.evaluate((el) => el.isConnected)).toBe(true);
    expect(await strip?.evaluate((el) => el.isConnected)).toBe(true);
  });
}
