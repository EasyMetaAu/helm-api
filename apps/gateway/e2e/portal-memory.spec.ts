import { expect, test } from "@playwright/test";
import { checkLayout } from "./fixtures/layout-budget.js";

// Portal memory: the same record layout as the admin (summary, then a facts table that
// loads as you scroll), scope fixed to the key. The MCP and portal APIs are mocked, so the
// spec needs no seeded memory.

const now = Date.now();
const iso = (minutes: number): string => new Date(now - minutes * 60_000).toISOString();
const facts = Array.from({ length: 60 }, (_, i) => ({
  id: `f${i}`,
  subject: `subject_${i}`,
  text: `${i === 41 ? "needle " : ""}fact number ${i}`,
  importance: 0.5,
  status: "active",
  superseded: false,
  createdAt: iso(500),
  updatedAt: iso(30 + i),
}));
const me = {
  role: "user",
  key_id: "k1",
  key_prefix: "helm_live_ab12",
  name: "My key",
  memory: { mode: "inject", project_id: "p", project_name: null, thread_source: "auto" },
};
const stats = {
  generatedAt: iso(0),
  scope: {},
  storage: {
    threads: 5,
    messages: 1249,
    observations: 19,
    facts: 60,
    activeFacts: 60,
    reflections: 1,
    activeReflections: 1,
  },
  queue: {
    pending: 0,
    running: 0,
    done: 19,
    failed: 0,
    open: 0,
    staleRunning: 0,
    oldestPendingAt: null,
    oldestRunningAt: null,
    newestDoneAt: iso(10),
    newestFailedAt: null,
    byType: [],
  },
  activity: {
    lastMessageAt: iso(12),
    lastObservationAt: iso(10),
    lastFactUpdatedAt: iso(9),
    lastReflectionUpdatedAt: iso(8),
  },
};

test("portal memory is a flat record page: filters live in the URL, rows load as you scroll", async ({
  page,
}) => {
  await page.addInitScript(() => sessionStorage.setItem("helm_portal_key", "helm_live_fixture"));
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/portal/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/memory/stats")) return route.fulfill({ json: stats });
    if (path.endsWith("/me")) return route.fulfill({ json: me });
    return route.fulfill({ json: {} });
  });
  await page.route("**/mcp", (route) => {
    const args = JSON.parse(route.request().postData() ?? "{}").params?.arguments ?? {};
    const offset = args.offset ?? 0;
    const result =
      args.type === "fact"
        ? { total: facts.length, facts: facts.slice(offset, offset + (args.limit ?? 100)) }
        : {
            total: 1,
            reflections: [
              {
                id: "r1",
                text: "The user is a backend engineer working on a gateway.",
                version: 3,
                status: "active",
                updatedAt: iso(56),
              },
            ],
          };
    return route.fulfill({
      json: {
        jsonrpc: "2.0",
        id: 1,
        result: { content: [{ type: "text", text: JSON.stringify(result) }] },
      },
    });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/portal/memory");
  await expect(page.getByTestId("memory-switch")).toBeVisible();
  await expect(page.getByTestId("reflection-row")).toContainText("backend engineer");
  // 25 rows first; the rest arrive as the table scrolls.
  const rows = page.getByTestId("fact-row");
  await expect(rows).toHaveCount(25);
  await rows.last().scrollIntoViewIfNeeded();
  await expect(rows).toHaveCount(50);
  await rows.last().scrollIntoViewIfNeeded();
  await expect(rows).toHaveCount(60);
  expect((await checkLayout(page, { boxBudget: 4 })).filter((v) => !/heading/.test(v))).toEqual([]);

  // The row menu (the "..." at the end of each row) is always fully inside the facts card,
  // from a small laptop up; nothing in a row is cut off at the card's edge.
  for (const width of [1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(300); // the table re-measures on its own container
    const card = await page.getByTestId("memory-facts").boundingBox();
    const menu = await page.getByTestId("fact-menu").first().boundingBox();
    expect(card, `${width}px card`).not.toBeNull();
    expect(menu, `${width}px menu`).not.toBeNull();
    expect((menu?.x ?? 0) + (menu?.width ?? 0), `${width}px menu right edge`).toBeLessThanOrEqual(
      (card?.x ?? 0) + (card?.width ?? 0) - 4,
    );
    const clipped = await page
      .getByTestId("fact-list")
      .evaluate((el) => el.scrollWidth > el.clientWidth + 1);
    expect(clipped, `${width}px fact list scrolls sideways`).toBe(false);
  }
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.getByLabel("Search facts").fill("needle");
  await expect(page).toHaveURL(/[?&]q=needle/);
  await expect(rows).toHaveCount(1);
  await page.reload();
  await expect(page.getByLabel("Search facts")).toHaveValue("needle");
  await expect(rows).toHaveCount(1);

  // A click on the row opens the edit dialog.
  await rows.first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(errors).toEqual([]);
});
