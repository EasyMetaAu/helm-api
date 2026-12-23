import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { ADMIN_PASSWORD, ADMIN_USER, basicHeader } from "./fixtures/admin.js";
import {
  checkLayout,
  LAYOUT_WIDTHS,
  measureChartsRow,
  measureLastTick,
} from "./fixtures/layout-budget.js";

// Layout budget (v2 redesign). Two parts:
//
//  1. "helpers" runs in every e2e run against inline HTML, no gateway page needed. It proves
//     the measurements themselves: a flat page passes, and each rule catches the mistake it
//     exists for (side-by-side sections, too many boxes, unequal tiles, overflow, tiny text).
//
//  2. "pages" runs the budget against real admin pages at 390 / 768 / 1440 / 3440, but ONLY
//     pages that already use the @helm/ui `Page` / `Section` primitives. Today none do, so
//     every entry is a skipped TODO. When a phase migrates a page, flip `migrated` to true
//     in the same PR; the spec then guards it for good. Keep this list in step with the plan
//     (docs/evidence/ui-audit-2026-12-21/redesign-plan-v2.md section 6).

const FLAT_PAGE = `
  <main style="font: 14px/20px sans-serif; width: 100%">
    <h1 style="font-size: 28px; margin: 24px 0">Keys</h1>
    <section data-ui="section" style="margin-bottom: 40px">
      <h2 style="font-size: 20px; margin: 0 0 16px">Today</h2>
      <div style="height: 80px">numbers</div>
    </section>
    <section data-ui="section" style="margin-bottom: 40px">
      <h2 style="font-size: 20px; margin: 0 0 16px">Settings</h2>
      <div data-ui="tile-grid" style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 24px">
        <div>one</div><div>two</div><div>three</div>
      </div>
    </section>
  </main>`;

const BAD_PAGE = `
  <main style="font: 14px/20px sans-serif; width: 100%">
    <h1>Keys</h1>
    <div style="display: flex; gap: 24px">
      <section data-ui="section" style="flex: 1; height: 300px"><h2>Left</h2></section>
      <section data-ui="section" style="flex: 1; height: 300px"><h2>Right</h2></section>
    </div>
    ${Array.from(
      { length: 6 },
      (_, i) =>
        `<div style="border: 1px solid #ccc; border-radius: 8px; width: 400px; height: 80px; margin: 4px">box ${i}</div>`,
    ).join("")}
    <div data-ui="tile-grid" style="display: flex">
      <div style="width: 100px">a</div><div style="width: 240px">b</div>
    </div>
    <p style="font-size: 10px">tiny</p>
    <div style="width: 5000px; height: 4px"></div>
  </main>`;

test.describe("layout budget helpers", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("a flat page of stacked sections is within budget", async ({ page }) => {
    await page.setContent(FLAT_PAGE);
    expect(await checkLayout(page)).toEqual([]);
  });

  test("each rule catches its own mistake", async ({ page }) => {
    await page.setContent(BAD_PAGE);
    const violations = (await checkLayout(page, { boxBudget: 4 })).join("\n");
    expect(violations).toContain("sections share a row: Left | Right");
    expect(violations).toMatch(/6 bordered boxes in the first 900px \(budget 4\)/);
    expect(violations).toMatch(/tile-grid #0 has unequal tiles: 100, 240/);
    expect(violations).toMatch(/horizontal overflow/);
    expect(violations).toMatch(/text under 12px: 10px "tiny"/);
  });

  test("a page with sections but no heading in the first 600px fails", async ({ page }) => {
    await page.setContent(
      `<main style="font: 14px/20px sans-serif"><div style="height: 700px"></div>
       <section data-ui="section"><h2>Late</h2></section></main>`,
    );
    expect(await checkLayout(page)).toContain("no section heading in the first 600px");
  });

  test("controls are not counted as boxes: a bordered button and chip stay free", async ({
    page,
  }) => {
    await page.setContent(
      `<main style="font: 14px/20px sans-serif"><section data-ui="section"><h2>Facts</h2>
       <button style="border: 1px solid #999; border-radius: 4px; width: 200px; height: 60px">Go</button>
       </section></main>`,
    );
    expect(await checkLayout(page, { boxBudget: 0 })).toEqual([]);
  });
});

// A page that needs data of its own builds it in `prepare` (a created key, a mocked account)
// and hands back the path to open; `cleanup` undoes it.
interface Prepared {
  path: string;
  cleanup?: () => Promise<void>;
}

const DAY = 86_400_000;

// A Claude subscription account with two quota windows, a current period and history, as the
// admin API returns them, so the provider page is measured with all its sections filled.
async function prepareProviderDetail(page: Page): Promise<Prepared> {
  const now = Date.now();
  const account = "layout@example.com";
  const period = (start: number, end: number, tokens: number, partial = false) => ({
    windowKey: "7d",
    periodStartMs: start,
    periodEndMs: end,
    requests: Math.round(tokens / 40_000),
    tokens,
    costUsd: tokens / 1_000_000,
    usedPercent: 40,
    approximate: false,
    partial,
  });
  await page.route("**/admin/api/oauth/overview*", (route) =>
    route.fulfill({
      json: {
        configured: true,
        selectionStrategy: "balanced",
        providers: [
          {
            id: "anthropic",
            name: "Anthropic",
            flow: "manual_paste",
            accounts: [
              {
                account,
                email: account,
                anthropicPlanType: "max",
                expiresAt: null,
                updatedAt: now,
                healthy: true,
                priority: 10,
                schedulable: true,
                fastMode: false,
                proxy: null,
                models: Array.from({ length: 14 }, (_, i) => `claude-layout-model-${i + 1}`),
              },
            ],
          },
        ],
        usage: [],
        quota: [],
        refresh: {
          state: "idle",
          jobId: null,
          requestedAt: null,
          startedAt: null,
          finishedAt: null,
          lastSuccessAt: null,
          nextAllowedAt: null,
          error: null,
        },
      },
    }),
  );
  await page.route("**/admin/api/oauth/quota", (route) =>
    route.fulfill({
      json: {
        quota: [
          {
            providerId: "anthropic",
            account,
            windows: [
              { key: "5h", usedPercent: 82, resetsAtMs: now + 3 * 3_600_000, windowMinutes: 300 },
              { key: "7d", usedPercent: 40, resetsAtMs: now + 3 * DAY, windowMinutes: 10_080 },
              {
                key: "7d-fable",
                usedPercent: 5,
                resetsAtMs: now + 3 * DAY,
                windowMinutes: 10_080,
              },
            ],
            capturedAt: now,
            source: "anthropic",
            usageLimitedUntilMs: null,
          },
        ],
      },
    }),
  );
  await page.route("**/admin/api/oauth/usage/periods*", (route) =>
    route.fulfill({
      json: {
        current: [period(now - 2 * DAY, now + 5 * DAY, 383_000_000, true)],
        periods: Array.from({ length: 6 }, (_, i) =>
          period(now - (9 + 7 * i) * DAY, now - (2 + 7 * i) * DAY, (6 - i) * 90_000_000),
        ),
        daily: [],
        weekly: [],
      },
    }),
  );
  return { path: `/admin/providers/${encodeURIComponent(`anthropic:${account}`)}` };
}

async function prepareKeyDetail(request: APIRequestContext): Promise<Prepared> {
  const created = await request.post("/admin/api/keys", {
    data: { role: "user", name: `layout budget key ${Date.now()}`, allowed_lanes: ["economy"] },
  });
  expect(created.status()).toBe(201);
  const key = (await created.json()) as { key_id: string };
  return {
    path: `/admin/keys/${key.key_id}`,
    cleanup: async () => {
      await request.delete(`/admin/api/keys/${key.key_id}`);
      await request.delete(`/admin/api/keys/${key.key_id}?purge=true`);
    },
  };
}

// A memory space exists once it holds a fact; an unknown space shows "not found" instead of the
// page this budget is about.
async function prepareMemoryScope(request: APIRequestContext): Promise<Prepared> {
  const project = `layout-budget-${Date.now()}`;
  const created = await request.post(`/admin/api/memory/facts?projectId=${project}`, {
    data: { subjectText: "layout budget", factText: `A fact so the space ${project} exists.` },
  });
  expect(created.status()).toBe(201);
  return { path: `/admin/memory?scope=default%7C${project}%7C%7C` };
}

// A page is listed here once a phase migrates it to Page / Section. `boxBudget` is 4 unless
// the plan allows more (request detail: 5).
const PAGES: Array<{
  name: string;
  path: string;
  phase: string;
  migrated: boolean;
  boxBudget?: number;
  prepare?: (context: { page: Page; request: APIRequestContext }) => Promise<Prepared>;
}> = [
  {
    name: "request detail",
    path: "/admin/requests/e2e-admin-trace-1",
    phase: "B",
    migrated: true,
    boxBudget: 5,
  },
  { name: "memory", path: "/admin/memory", phase: "B", migrated: true },
  {
    name: "memory scope page",
    path: "/admin/memory",
    phase: "B",
    migrated: true,
    prepare: ({ request }) => prepareMemoryScope(request),
  },
  {
    name: "provider detail",
    path: "/admin/providers",
    phase: "C",
    migrated: true,
    prepare: ({ page }) => prepareProviderDetail(page),
  },
  {
    name: "key detail",
    path: "/admin/keys",
    phase: "C",
    migrated: true,
    prepare: ({ request }) => prepareKeyDetail(request),
  },
  { name: "settings", path: "/admin/settings", phase: "D", migrated: true },
  { name: "overview", path: "/admin/", phase: "D", migrated: true },
  { name: "keys", path: "/admin/keys", phase: "E", migrated: true },
  { name: "requests", path: "/admin/requests", phase: "E", migrated: true },
  { name: "providers", path: "/admin/providers", phase: "E", migrated: true },
  { name: "classifier", path: "/admin/classifier", phase: "F", migrated: true },
  { name: "policies", path: "/admin/policies", phase: "F", migrated: true },
  { name: "lanes", path: "/admin/lanes", phase: "F", migrated: true },
];

// v3: the trend (8 of 12 columns) and tokens by model (4) are two cards on one grid: stacked on
// a phone and tablet, side by side (about 2 : 1, tops aligned, nothing left empty) from a
// laptop up (the page is >= 64rem wide). The chart keeps its height.
async function expectChartsRow(page: Page, width: number) {
  const { trend, share, chart } = await measureChartsRow(page);
  const label = `${width}px`;
  expect(chart.height, label).toBeGreaterThan(150);
  if (width >= 1440) {
    expect(Math.abs(trend.top - share.top), label).toBeLessThanOrEqual(2);
    expect(share.left, label).toBeGreaterThanOrEqual(trend.right);
    const ratio = trend.width / share.width;
    expect(ratio, label).toBeGreaterThan(1.7);
    expect(ratio, label).toBeLessThan(2.3);
    // together they fill the content width: no large empty area on the right
    expect(share.right, label).toBeGreaterThan(width * 0.9);
  } else {
    expect(share.top, label).toBeGreaterThanOrEqual(trend.top + trend.height - 2);
    expect(Math.abs(share.left - trend.left), label).toBeLessThanOrEqual(1);
  }
}

// The admin stats an Overview with real traffic reads: twelve hourly buckets and eight models,
// so "Tokens by model" shows the donut, five named rows and "Other".
function statsWithModels(models = 8) {
  const now = Date.now();
  return {
    totals: {
      requests: 480,
      okCount: 470,
      errorCount: 10,
      totalCostUsd: 12.34,
      promptTokens: 4_000_000,
      completionTokens: 80_000,
      cachedTokens: 3_000_000,
      cacheCreationTokens: 0,
      avgLatencyMs: 2300,
      avgTps: 61.2,
    },
    series: Array.from({ length: 12 }, (_, i) => ({
      bucketStartMs: now - (12 - i) * 3_600_000,
      requests: 40,
      promptTokens: 300_000 + i * 10_000,
      completionTokens: 6_000,
      cachedTokens: 200_000,
      cacheCreationTokens: 0,
      costUsd: 1,
    })),
    byModel: Array.from({ length: models }, (_, i) => ({
      servedModel: `provider/model-name-${i + 1}`,
      promptTokens: 900_000 - i * 100_000,
      completionTokens: 10_000,
      totalTokens: 910_000 - i * 100_000,
      requests: 100 - i * 10,
      costUsd: 1.5 - i * 0.1,
    })),
  };
}

test.describe("admin overview with a donut", () => {
  test.use({
    extraHTTPHeaders: { Authorization: basicHeader(ADMIN_USER, ADMIN_PASSWORD) },
  });

  test("tokens by model keeps the donut beside the list and stays within budget", async ({
    page,
  }) => {
    await page.route("**/admin/api/stats*", (route) => route.fulfill({ json: statsWithModels() }));
    for (const width of [...LAYOUT_WIDTHS, 1920, 2560]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/admin/");
      const donut = page.getByTestId("model-donut");
      await expect(donut).toBeVisible();
      await expect(donut.locator("path")).toHaveCount(6);
      await expect(page.getByTestId("model-share-row")).toHaveCount(6);
      // No horizontal scroll inside the section, at any width.
      const card = page.getByTestId("model-share-card");
      const overflow = await card.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(overflow, `${width}px`).toBeLessThanOrEqual(0);
      expect(await checkLayout(page), `${width}px`).toEqual([]);
      await expectChartsRow(page, width);
      // the last x-axis label is drawn whole, inside the chart box
      const tick = await measureLastTick(page);
      expect(tick.labelRight, `${width}px last tick "${tick.text}"`).toBeLessThanOrEqual(
        tick.boxRight + 0.5,
      );
    }
  });
});

test.describe("admin overview of a new instance (with the checklist)", () => {
  test.use({
    extraHTTPHeaders: { Authorization: basicHeader(ADMIN_USER, ADMIN_PASSWORD) },
  });

  // The test gateway has an environment-key provider, so the checklist is hidden on the plain
  // overview case. Answering the provider reads with an empty setup brings the checklist back
  // and keeps it inside the same budget.
  for (const width of [...LAYOUT_WIDTHS, 1920]) {
    test(`overview with the checklist at ${width}px stays within the layout budget`, async ({
      page,
    }) => {
      await page.route("**/admin/api/oauth/overview*", (route) =>
        route.fulfill({
          json: {
            configured: true,
            selectionStrategy: "balanced",
            providers: [],
            usage: [],
            quota: [],
            refresh: {
              state: "idle",
              jobId: null,
              requestedAt: null,
              startedAt: null,
              finishedAt: null,
              lastSuccessAt: null,
              nextAllowedAt: null,
              error: null,
            },
          },
        }),
      );
      await page.route("**/admin/api/api-key-pools", (route) =>
        route.fulfill({ json: { pools: [] } }),
      );
      await page.route("**/admin/api/providers", (route) =>
        route.fulfill({ json: { providers: [] } }),
      );
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/admin/");
      await expect(page.getByTestId("onboarding-provider")).toBeVisible();
      expect(await checkLayout(page), `${width}px`).toEqual([]);
    });
  }
});

test.describe("layout budget pages", () => {
  test.use({
    extraHTTPHeaders: { Authorization: basicHeader(ADMIN_USER, ADMIN_PASSWORD) },
  });

  for (const entry of PAGES) {
    for (const width of LAYOUT_WIDTHS) {
      const title = `${entry.name} at ${width}px stays within the layout budget`;
      if (!entry.migrated) {
        test.skip(`${title} (TODO phase ${entry.phase}: migrate to Page/Section first)`, () => {});
        continue;
      }
      test(title, async ({ page, request }) => {
        const prepared = (await entry.prepare?.({ page, request })) ?? { path: entry.path };
        try {
          await page.setViewportSize({ width, height: 900 });
          await page.goto(prepared.path);
          await expect(page.locator("[data-ui=page]")).toBeVisible();
          expect(await checkLayout(page, { boxBudget: entry.boxBudget })).toEqual([]);
        } finally {
          await prepared.cleanup?.();
        }
      });
    }
  }
});
