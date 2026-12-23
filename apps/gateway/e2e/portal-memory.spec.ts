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
  const requests: number[] = [];
  await page.route("**/mcp", (route) => {
    const args = JSON.parse(route.request().postData() ?? "{}").params?.arguments ?? {};
    const offset = args.offset ?? 0;
    const matches = facts.filter(
      (f) => !args.search || f.text.includes(args.search) || f.subject?.includes(args.search),
    );
    if (args.type === "fact") requests.push(args.limit);
    const result =
      args.type === "fact"
        ? { total: matches.length, facts: matches.slice(offset, offset + (args.limit ?? 100)) }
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
  await expect(page.getByTestId("memory-reflections")).toContainText("backend engineer");
  // 25 rows first; the rest arrive as the table scrolls.
  const rows = page.getByTestId("fact-row");
  await expect(rows).toHaveCount(25);
  expect(requests).toEqual([25]);
  await rows.last().scrollIntoViewIfNeeded();
  await expect(rows).toHaveCount(50);
  await rows.last().scrollIntoViewIfNeeded();
  await expect(rows).toHaveCount(60);
  // Refresh the entire visible list without collapsing to the first 25 rows.
  await page.getByTestId("refresh-now").click();
  await expect.poll(() => requests.at(-1), { timeout: 1500 }).toBeGreaterThanOrEqual(60);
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

test("Portal follows versioned references, keeps history separate and clears unavailable sources", async ({
  page,
}) => {
  await page.addInitScript(() => sessionStorage.setItem("helm_portal_key", "helm_live_fixture"));
  await page.route("**/portal/api/**", (r) =>
    r.fulfill({ json: r.request().url().endsWith("/me") ? me : stats }),
  );
  const ref = { kind: "message", id: "msg1", version: "rev1" };
  let revoked = false;
  await page.route("**/mcp", (r) => {
    const { name, arguments: args } = r.request().postDataJSON().params;
    const error = name === "memory_open" && revoked;
    const payload =
      name === "memory_find"
        ? {
            hits: args.history ? [{ ref, at: iso(55), author: "user", excerpt: "退款期限" }] : [],
            next: null,
            degraded: [],
          }
        : name === "memory_open"
          ? { ref, text: args.ref.version === "rev1" ? "原句为七天" : "错误版本", next: null }
          : { facts: [], reflections: [], total: 0 };
    return r.fulfill({
      json: {
        jsonrpc: "2.0",
        id: 1,
        result: {
          isError: error,
          content: [{ type: "text", text: error ? "source expired" : JSON.stringify(payload) }],
        },
      },
    });
  });
  await page.goto("/portal/memory");
  const panel = page.getByTestId("evidence-search");
  await panel.locator('input[type="search"]').fill("退款");
  await panel.getByRole("checkbox").press("Space");
  await expect(panel.getByRole("checkbox")).toBeChecked();
  await panel.locator('button[type="submit"]').click();
  await panel.getByText("退款期限").click();
  await expect(panel.getByText("原句为七天")).toBeVisible();
  revoked = true;
  await panel.getByText("退款期限").click();
  await expect(panel.getByText("原句为七天")).toHaveCount(0);
  await expect(panel.getByRole("alert")).toBeVisible();
});

test("a second authorized Portal client reads a saved decision from the real store, then loses access on withdrawal", async ({
  page,
  request,
}) => {
  const answer = "青杉验收日期为周三";
  async function rpc(name: string, args: object, client = "basic") {
    const res = await request.post("/mcp", {
      headers: { Authorization: "Bearer helm_live_e2e_mem_" + client },
      data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    });
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.error).toBeUndefined();
    return body.result;
  }
  const saved = await rpc("memory_add", { type: "fact", text: answer, subject: "青杉验收日期" });
  expect(saved.isError).toBeFalsy();
  const id = JSON.parse(saved.content[0].text).added[0];
  expect(id).toBeTruthy();
  const read = async (client: string) => rpc("memory_get", { type: "fact", id }, client);
  expect((await read("prefix")).isError).toBe(true);
  expect(JSON.parse((await read("second")).content[0].text).text).toBe(answer);
  await page.addInitScript(() =>
    sessionStorage.setItem("helm_portal_key", "helm_live_e2e_mem_second"),
  );
  await page.goto("/portal/memory");
  const panel = page.getByTestId("evidence-search");
  await panel.getByRole("searchbox").fill("青杉验收日期");
  await panel.locator('button[type="submit"]').click();
  await panel.getByRole("button", { name: answer }).click();
  await expect(panel.locator("blockquote")).toHaveText(answer);
  const withdrawn = await rpc("memory_disable", { type: "fact", id, disabled: true });
  expect(JSON.parse(withdrawn.content[0].text).changed).toBe(true);
  await panel.getByRole("button", { name: answer }).click();
  await expect(panel.getByRole("alert")).toBeVisible();
  await expect(panel.getByText(answer)).toHaveCount(0);
  const result = await rpc("memory_find", { query: "青杉验收日期", history: true }, "second");
  expect(JSON.parse(result.content[0].text).hits).toEqual([]);
  expect(JSON.parse((await read("basic")).content[0].text).disabled).toBe(true);
});
