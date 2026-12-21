import { expect, type Page, test } from "@playwright/test";
import { SEED_TRACE_ID } from "./fixtures/admin.js";
import { LONG_REQUEST_BODY, LONG_SSE } from "./fixtures/long-strings.js";

// A long unbroken string in a captured body must stay inside its viewer. If it widens the
// main column, the flex sidebar is squeezed (labels cut to "Overv…") and the page scrolls
// sideways. Runs against the NORMAL shell (no height/overflow tricks) at 1440 wide.
// Runs in the `admin` Playwright project (pre-emptive Basic auth), see playwright.config.ts.

const BASE = "http://127.0.0.1:8090";

async function mock(page: Page) {
  await page.route(`**/admin/api/requests/${SEED_TRACE_ID}/payload*`, (route) => {
    const part = new URL(route.request().url()).searchParams.get("part");
    if (part === "meta") {
      return route.fulfill({
        json: {
          captured: true,
          source: "payload",
          exact: true,
          parts: { request: true, response: true, upstream_request: false },
        },
      });
    }
    const value = part === "response" ? LONG_SSE : LONG_REQUEST_BODY;
    return route.fulfill({ json: { captured: true, source: "payload", exact: true, part, value } });
  });
}

async function metrics(page: Page) {
  return page.evaluate(() => {
    const main = document.querySelector("main") as HTMLElement;
    const aside = document.querySelector("aside") as HTMLElement;
    // The wrapping viewer boxes (tree, assembled stream, chunk list, conversation) wrap long
    // strings; none of them may scroll sideways or clip. Code blocks (raw/formatted text)
    // are allowed to scroll inside their own box, so they are not listed.
    const wrapping = ["jsonviewer-tree", "streamviewer-assembled", "streamviewer-chunks"];
    let boxOverflow = 0;
    for (const id of wrapping) {
      const el = document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
      if (!el || el.hidden || el.offsetParent === null) continue;
      boxOverflow = Math.max(boxOverflow, el.scrollWidth - el.clientWidth);
    }
    return {
      aside: Math.round(aside.getBoundingClientRect().width),
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      mainOverflow: main.scrollWidth - main.clientWidth,
      boxOverflow,
    };
  });
}

test.use({ viewport: { width: 1440, height: 900 } });

test("a long unbroken string stays inside the viewers and never squeezes the sidebar", async ({
  page,
}) => {
  await mock(page);
  await page.goto(`${BASE}/admin/requests/${SEED_TRACE_ID}`);
  await expect(page.locator("aside")).toBeVisible();
  await expect(page.getByTestId("request-view-chat")).toBeVisible();
  const before = await metrics(page);
  expect(before.aside).toBe(224);

  await page.getByTestId("request-view-raw").click();
  await page.getByTestId("load-request-body").click();
  await expect(page.getByTestId("request-body")).toBeVisible();

  const check = async (label: string) => {
    const m = await metrics(page);
    expect(m, label).toEqual({
      aside: before.aside,
      docOverflow: 0,
      mainOverflow: 0,
      boxOverflow: 0,
    });
  };

  await check("tree");
  await page.getByTestId("jsontree-expand-all").click();
  await check("tree expanded");
  await page.getByRole("button", { name: "Formatted" }).click();
  await check("formatted");
  await page.getByRole("button", { name: "Raw", exact: true }).click();
  await check("raw");

  // The response is loaded on its own first: loading the conversation loads both parts.
  await page.getByTestId("tab-response").click();
  await page.getByTestId("load-response-body").click();
  await expect(page.getByTestId("streamviewer-assembled")).toBeVisible();
  await check("stream assembled");
  await page.getByRole("button", { name: "Chunks" }).click();
  await check("stream chunks");
  await page.getByRole("button", { name: "Raw", exact: true }).click();
  await check("stream raw");

  await page.getByTestId("request-view-chat").click();
  // Both parts are already loaded by now, so the conversation may already be built.
  const load = page.getByTestId("load-conversation");
  if ((await load.count()) > 0) await load.click();
  await expect(page.getByTestId("conversation")).toBeVisible();
  await page.getByTestId("conversation-expand-all").click();
  await check("conversation");
});
