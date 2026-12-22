import { expect, test } from "@playwright/test";
import { checkLayout, LAYOUT_WIDTHS } from "./fixtures/layout-budget.js";

function detailFixture() {
  const detail = {
    request_id: "portal-detail",
    trace_id: "client-trace",
    requested_model: "minimax-video",
    created_at: Date.now(),
    key_prefix: "helm_live_test",
    key_name: "My key",
    classifier: {
      task_type: "video",
      complexity: "low",
      confidence: 1,
      decided_by: "default",
      constraints: {},
      explanation: [],
    },
    policy: { matched_policy_id: null, reason: "video_generation" },
    lane: { selected_lane: "video", candidate_chain: ["minimax/MiniMax-H3"] },
    provider_attempts: [
      {
        alias: "minimax/MiniMax-H3",
        provider_name: "minimax",
        provider_model: "MiniMax-H3",
        skipped: false,
        status: "error",
        error_class: "upstream_rejected",
        latency_ms: 396,
        cost_usd: null,
        error_detail: {
          upstream_status: 401,
          message: "Native media request failed",
          provider_raw: { error: { code: "invalid_api_key" }, request_id: "upstream-123" },
        },
      },
    ],
    serving_account: {
      kind: "api_key",
      provider_id: "minimax",
      account: "account-id",
      label: "MiniMax team",
    },
    final: { status: "error", model_alias: null, error_reason: "upstream_rejected" },
    latency_total_ms: 396,
    generation_ms: null,
    fallback_count: 0,
    request_body_bytes: 100,
    cost_breakdown: { eval_usd: null, completion_usd: null, total_usd: null },
  };
  Object.assign(detail.final, { error_detail: detail.provider_attempts[0]!.error_detail });
  return detail;
}

test("Portal shows the full owned request trail and loads upstream bodies with bearer auth", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() =>
    sessionStorage.setItem("helm_portal_key", "helm_live_portal_fixture"),
  );
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const detail = detailFixture();
  const parts: string[] = [];
  await page.route("**/portal/api/requests/portal-detail**", async (route) => {
    expect(route.request().headers().authorization).toBe("Bearer helm_live_portal_fixture");
    const url = new URL(route.request().url());
    if (!url.pathname.endsWith("/payload")) return route.fulfill({ json: { decision: detail } });
    const part = url.searchParams.get("part");
    if (part === "meta")
      return route.fulfill({
        json: {
          captured: true,
          exact: true,
          source: "payload",
          parts: { request: true, response: false, upstream_request: true },
        },
      });
    parts.push(part ?? "");
    return route.fulfill({
      contentType: "application/vnd.helm.payload",
      body: JSON.stringify({
        model: part === "upstream_request" ? "MiniMax-H3" : "minimax-video",
        prompt: "A test scene",
      }),
    });
  });
  await page.goto("/portal/requests/portal-detail");
  await expect(page.getByTestId("request-summary")).toContainText("My key");
  // The routing stage draws the route; the full step-by-step list opens under it.
  await expect(page.getByTestId("routing-stage")).toBeVisible();
  // This request failed, so the list opens by itself.
  await expect(page.getByTestId("stage-steps-toggle")).toHaveAttribute("aria-expanded", "true");
  for (const id of [
    "chain-classifier",
    "chain-eval",
    "chain-policy",
    "chain-lanes",
    "chain-attempts",
    "cost-breakdown",
    "token-usage",
    "throughput",
  ])
    await expect(page.getByTestId(id)).toBeVisible();
  await expect(page.getByTestId("chain-attempts")).toContainText("MiniMax team");
  // The failure is plain text; only the raw upstream body is folded.
  await expect(page.getByTestId("attempt-error-detail")).toContainText(
    "Native media request failed",
  );
  await expect(page.getByTestId("attempt-error-detail")).not.toContainText("invalid_api_key");
  await page
    .getByTestId("attempt-error-detail")
    .getByRole("button", { name: "Raw upstream response" })
    .click();
  await expect(page.getByTestId("attempt-error-detail")).toContainText("invalid_api_key");
  // The failure leads the page: the conclusion bar says what went wrong in plain words.
  await expect(page.getByTestId("conclusion-bar")).toHaveAttribute("data-tone", "danger");
  // The full error lives in the Response tab; the chosen tab is kept in the URL.
  await page.getByTestId("tab-response").click();
  await expect(page).toHaveURL(/[?&]tab=response/);
  await expect(page.getByTestId("request-error")).toContainText("401");
  expect(parts).toEqual([]);
  await page.getByTestId("tab-upstream").click();
  await page.getByTestId("load-upstream-request").click();
  await expect(page.getByTestId("upstream-request-body")).toContainText("MiniMax-H3");
  expect(parts.sort()).toEqual(["request", "upstream_request"]);
  await expect(page.getByTestId("retry-request")).toHaveCount(0);
  await expect(page.locator('a[href^="/admin"]')).toHaveCount(0);
  for (const width of LAYOUT_WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    // The Portal page is the same one-column layout: it keeps the same layout budget.
    expect(await checkLayout(page, { boxBudget: 5 })).toEqual([]);
  }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`portal-detail-${width}.png`),
      fullPage: true,
    });
  }
  expect(errors).toEqual([]);
});

test("Portal request page: the chosen tab is restored after leaving for the list and pressing Back", async ({
  page,
}) => {
  await page.addInitScript(() =>
    sessionStorage.setItem("helm_portal_key", "helm_live_portal_fixture"),
  );
  const detail = detailFixture();
  // The list page asks who the key is (for its lane filter); the fixture key is not real.
  await page.route("**/portal/api/me", (route) =>
    route.fulfill({ json: { key_prefix: "helm_live_test", role: "user", allowed_lanes: null } }),
  );
  await page.route(/\/portal\/api\/requests(\?|$)/, (route) =>
    route.fulfill({ json: { items: [], total: 0 } }),
  );
  await page.route("**/portal/api/requests/portal-detail**", async (route) => {
    const url = new URL(route.request().url());
    if (!url.pathname.endsWith("/payload")) return route.fulfill({ json: { decision: detail } });
    return route.fulfill({ json: { captured: false, exact: false, source: "none", parts: {} } });
  });
  await page.goto("/portal/requests/portal-detail");
  const response = page.getByTestId("tab-response");
  await response.click();
  await expect(page).toHaveURL(/[?&]tab=response\b/);
  await expect(response).toHaveAttribute("aria-selected", "true");
  // Leave for the request list with a client-side move, then press Back.
  await page.locator('a[href$="/portal/requests"]:visible').first().click();
  await expect(page).toHaveURL(/\/portal\/requests$/);
  await page.goBack();
  await expect(page).toHaveURL(/[?&]tab=response\b/);
  await expect(page.getByTestId("tab-response")).toHaveAttribute("aria-selected", "true");
});
