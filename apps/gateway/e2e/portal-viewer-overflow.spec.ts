import { expect, type Page, test } from "@playwright/test";
import { LONG_REQUEST_BODY, LONG_SSE } from "./fixtures/long-strings.js";

// Portal twin of viewer-overflow-admin.spec.ts: a long unbroken string in a captured body
// stays inside its viewer, and the page never scrolls sideways. Normal shell, 1440 wide.

test.use({ viewport: { width: 1440, height: 900 } });

function detail() {
  return {
    request_id: "portal-long",
    trace_id: "client-trace",
    requested_model: "claude-sonnet-synthetic",
    created_at: Date.now(),
    key_prefix: "helm_live_test",
    key_name: "Demo key",
    classifier: {
      task_type: "chat",
      complexity: "low",
      confidence: 1,
      decided_by: "default",
      constraints: {},
      explanation: [],
    },
    policy: { matched_policy_id: null, reason: "default" },
    lane: { selected_lane: "balanced", candidate_chain: ["anthropic/claude-sonnet-synthetic"] },
    provider_attempts: [],
    serving_account: null,
    final: {
      status: "success",
      model_alias: "anthropic/claude-sonnet-synthetic",
      error_reason: null,
    },
    latency_total_ms: 2100,
    generation_ms: 1900,
    fallback_count: 0,
    request_body_bytes: 4096,
    cost_breakdown: { eval_usd: null, completion_usd: null, total_usd: null },
  };
}

async function metrics(page: Page) {
  return page.evaluate(() => {
    const wrapping = ["jsonviewer-tree", "streamviewer-assembled", "streamviewer-chunks"];
    let boxOverflow = 0;
    for (const id of wrapping) {
      const el = document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
      if (!el || el.hidden || el.offsetParent === null) continue;
      boxOverflow = Math.max(boxOverflow, el.scrollWidth - el.clientWidth);
    }
    return { docOverflow: document.documentElement.scrollWidth - window.innerWidth, boxOverflow };
  });
}

test("portal: a long unbroken string stays inside the viewers and the page never scrolls sideways", async ({
  page,
}) => {
  await page.addInitScript(() =>
    sessionStorage.setItem("helm_portal_key", "helm_live_portal_fixture"),
  );
  await page.route("**/portal/api/requests/portal-long**", (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.endsWith("/payload")) return route.fulfill({ json: { decision: detail() } });
    const part = url.searchParams.get("part");
    if (part === "meta")
      return route.fulfill({
        json: {
          captured: true,
          exact: true,
          source: "payload",
          parts: { request: true, response: true, upstream_request: false },
        },
      });
    const value = part === "response" ? LONG_SSE : LONG_REQUEST_BODY;
    return route.fulfill({ json: { captured: true, source: "payload", exact: true, part, value } });
  });
  await page.goto("/portal/requests/portal-long");
  await expect(page.getByTestId("request-view-raw")).toBeVisible();
  const check = async (label: string) =>
    expect(await metrics(page), label).toEqual({ docOverflow: 0, boxOverflow: 0 });

  await page.getByTestId("request-view-raw").click();
  await page.getByTestId("load-request-body").click();
  await expect(page.getByTestId("request-body")).toBeVisible();
  await check("tree");
  await page.getByTestId("jsontree-expand-all").click();
  await check("tree expanded");
  await page.getByRole("button", { name: "Formatted" }).click();
  await check("formatted");
  await page.getByRole("button", { name: "Raw", exact: true }).click();
  await check("raw");

  await page.getByTestId("tab-response").click();
  await page.getByTestId("load-response-body").click();
  await expect(page.getByTestId("streamviewer-assembled")).toBeVisible();
  await check("stream assembled");
  await page.getByRole("button", { name: "Chunks" }).click();
  await check("stream chunks");
  await page.getByRole("button", { name: "Raw", exact: true }).click();
  await check("stream raw");

  await page.getByTestId("request-view-chat").click();
  const load = page.getByTestId("load-conversation");
  if ((await load.count()) > 0) await load.click();
  await expect(page.getByTestId("conversation")).toBeVisible();
  await page.getByTestId("conversation-expand-all").click();
  await check("conversation");
});
