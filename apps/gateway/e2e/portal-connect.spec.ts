import { expect, type Page, test } from "@playwright/test";
import { chooseOption } from "./fixtures/select.js";

// The Connect page reads the key's allowed lanes from /portal/api/me for its lane picker.
// The browser keys in these tests are not real, so the call is answered here; a key that
// may use any lane keeps a "type your own" entry.
async function mockMe(page: Page, me: Record<string, unknown> = {}) {
  await page.route("**/portal/api/me", (route) =>
    route.fulfill({
      json: {
        key_prefix: "helm_live_br",
        role: "user",
        allowed_lanes: null,
        client_policy: null,
        rate_limit: { rpm: null, tpm: null },
        concurrency_limit: null,
        allow_custom_model: false,
        allow_fast_mode: false,
        request_content: { mode: "none", retention_days: null },
        budget: {
          requests: null,
          tokens: null,
          spend_usd: null,
          window_seconds: null,
          weekly_anchor: null,
          current_cycle: null,
          behavior: "reject",
        },
        memory: { mode: "off", project_id: null, project_name: null, thread_source: "auto" },
        ...me,
      },
    }),
  );
}

// Pick "Type your own…" in the lane picker, then type the lane or model name.
async function typeLane(page: Page, name: string) {
  await chooseOption(page.getByRole("combobox", { name: "Lane", exact: true }), "__custom__");
  await page.getByLabel("Lane or model name", { exact: true }).fill(name);
}

test("connection check proves inference separately from authentication", async ({
  page,
}, testInfo) => {
  await page.addInitScript(() =>
    sessionStorage.setItem("helm_portal_key", "helm_live_browser_fixture"),
  );
  await mockMe(page);
  await page.route("**/mcp", (route) => route.fulfill({ status: 404, body: "disabled" }));
  await page.route("**/v1/models", (route) => route.fulfill({ json: { data: [{ id: "auto" }] } }));
  let attempts = 0;
  await page.route("**/v1/messages", async (route) => {
    attempts++;
    expect(route.request().postDataJSON()).toMatchObject({ model: "work", stream: true });
    const body = [
      { type: "content_block_delta", delta: { type: "text_delta", text: "OK" } },
      { type: "message_delta", delta: { stop_reason: "end_turn" } },
      { type: "message_stop" },
    ]
      .map((value) => `data: ${JSON.stringify(value)}\n\n`)
      .join("");
    await route.fulfill({
      contentType: "text/event-stream",
      headers: { "X-Helm-Request-Id": "inference-fixture", "X-Trace-Id": "not-the-request" },
      body,
    });
  });
  await page.goto("/portal/connect");
  await expect(page.getByRole("heading", { name: "1. Choose a client" })).toBeVisible();
  await expect(page.getByText("Configuration ready to copy", { exact: true })).toBeVisible();
  await typeLane(page, "work");
  await expect(page.getByText("Provider charges may apply.", { exact: false })).toBeVisible();
  expect(attempts).toBe(0);
  await page.getByRole("button", { name: "Test inference", exact: true }).click();
  await expect(page.getByText("Inference completed", { exact: true })).toBeVisible();
  await expect(page.getByText("Authentication passed", { exact: true })).toBeVisible();
  expect(attempts).toBe(1);
  await expect(page.getByRole("link", { name: "View test request" })).toHaveAttribute(
    "href",
    "/portal/requests/inference-fixture",
  );
  await expect(page.getByText("Local client not verified", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Browser checks do not verify your local client configuration.", {
      exact: true,
    }),
  ).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("connection-success.png"), fullPage: true });

  await page.getByRole("tab", { name: "Codex", exact: true }).click();
  await expect(page.getByText("codex --profile helm", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "View test request" })).toHaveCount(0);
  await expect(page.getByText("Authentication passed", { exact: true })).toHaveCount(0);
  await page.route("**/v1/responses", (route) =>
    route.fulfill({ status: 503, json: { error: { message: "offline" } } }),
  );
  await page.getByRole("button", { name: "Test inference", exact: true }).click();
  await expect(page.getByText("Inference not confirmed", { exact: true })).toBeVisible();
  await expect(page.getByText("Authentication passed", { exact: true })).toBeVisible();
  await expect(page.getByText("HTTP 503", { exact: true })).toBeVisible();
  await expect(
    page.getByText(
      "Check the lane and available capacity, then retry. An administrator can inspect the request details.",
      { exact: true },
    ),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Test inference", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: testInfo.outputPath("connection-failure.png"), fullPage: true });
});

test("copying configuration is separate from authentication, cancellation and client verification", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript(() => sessionStorage.setItem("helm_portal_key", "helm_fixture_key"));
  await mockMe(page);
  await page.route("**/mcp", (route) => route.fulfill({ status: 404 }));
  await page.goto("/portal/connect");
  await page.getByRole("button", { name: "Copy", exact: true }).last().click();
  await expect(page.getByText("Configuration copied", { exact: true })).toBeVisible();
  await expect(page.getByText("Authentication passed", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Local client not verified", { exact: true })).toBeVisible();
  await typeLane(page, "work");
  await expect(page.getByText("Configuration ready to copy", { exact: true })).toBeVisible();
  await expect(page.locator("pre")).toContainText("ANTHROPIC_MODEL='work'");
  await page.route("**/v1/models", (route) => route.fulfill({ status: 401, json: {} }));
  await page.getByRole("button", { name: "Test inference", exact: true }).click();
  await expect(page.getByText("Authentication failed", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Check your key and its permissions, then sign in again if needed."),
  ).toBeVisible();
  await page.route("**/v1/models", (route) => route.fulfill({ json: { data: [] } }));
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/v1/messages", async (route) => {
    await held;
    await route.abort().catch(() => {});
  });
  await page.getByRole("button", { name: "Test inference", exact: true }).click();
  await expect(
    page.getByText("Authentication passed. Waiting for a complete response…"),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: "Codex", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByText("Test cancelled. Run it again when ready.")).toBeVisible();
  await expect(page.getByText("Authentication passed", { exact: true })).toBeVisible();
  release();
});

test("a completed test opens its own portal request record", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => sessionStorage.setItem("helm_portal_key", "helm_fixture_key"));
  await mockMe(page);
  await page.route("**/mcp", (route) => route.fulfill({ status: 404 }));
  await page.route("**/v1/models", (route) => route.fulfill({ json: { data: [] } }));
  await page.route("**/v1/chat/completions", (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      headers: { "X-Helm-Request-Id": "own-request" },
      body: 'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    }),
  );
  await page.route("**/portal/api/requests/own-request", (route) =>
    route.fulfill({
      json: {
        decision: {
          request_id: "own-request",
          trace_id: "own-request",
          requested_model: "auto",
          created_at: Date.now(),
          classifier: {
            task_type: "chat",
            complexity: "low",
            confidence: 1,
            decided_by: "default",
            constraints: {},
            explanation: [],
          },
          policy: { matched_policy_id: null, reason: "default" },
          lane: { selected_lane: "balanced", candidate_chain: ["fixture-model"] },
          provider_attempts: [],
          final: {
            status: "ok",
            model_alias: "fixture-model",
            provider_model: "fixture-model",
            error_reason: null,
          },
          latency_total_ms: 10,
          fallback_count: 0,
          usage: null,
          cost_breakdown: { eval_usd: null, completion_usd: null, total_usd: null },
        },
      },
    }),
  );
  await page.route("**/portal/api/requests/own-request/payload?part=meta", (route) =>
    route.fulfill({ json: { captured: false } }),
  );
  await page.goto("/portal/connect");
  await expect(page).toHaveTitle("Helm Portal");
  await page.getByRole("tab", { name: "OpenAI SDK", exact: true }).click();
  await page.getByRole("button", { name: "Test inference", exact: true }).click();
  await expect(page.getByText("Inference completed", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "View test request" }).click();
  await expect(page).toHaveURL(/\/portal\/requests\/own-request$/);
  await expect(
    page.getByRole("heading", { name: "Request trail", exact: true, level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByTestId("request-summary").getByText("fixture-model", { exact: true }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("the client and the shell are in the URL, and the shell changes the commands", async ({
  page,
}) => {
  await page.addInitScript(() => sessionStorage.setItem("helm_portal_key", "helm_fixture_key"));
  await mockMe(page);
  await page.route("**/mcp", (route) => route.fulfill({ status: 404 }));
  await page.goto("/portal/connect");
  await page.getByRole("tab", { name: "Codex", exact: true }).click();
  await expect(page).toHaveURL(/\/portal\/connect\?client=codex$/);
  await page.getByRole("radio", { name: "Windows", exact: true }).click();
  await expect(page).toHaveURL(/client=codex&os=windows$/);
  await expect(page.locator("pre")).toContainText('$env:HELM_API_KEY="helm_fixtu');
  await expect(page.locator("pre")).not.toContainText("export HELM_API_KEY");

  // A refresh, and a copied link, restore the same view.
  await page.reload();
  await expect(page.getByRole("tab", { name: "Codex", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByRole("radio", { name: "Windows", exact: true })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.getByRole("radio", { name: "macOS / Linux", exact: true }).click();
  await expect(page.locator("pre")).toContainText('export HELM_API_KEY="helm_fixtu');
});

test("the lane picker lists the key's lanes and explains auto", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("helm_portal_key", "helm_fixture_key"));
  await mockMe(page, { allowed_lanes: ["work", "cheap"], allow_custom_model: false });
  await page.route("**/mcp", (route) => route.fulfill({ status: 404 }));
  await page.goto("/portal/connect");
  const lane = page.getByRole("combobox", { name: "Lane", exact: true });
  await expect(lane).toHaveAttribute("data-value", "auto");
  await lane.click();
  await expect(page.getByRole("listbox").getByRole("option")).toHaveText(["auto", "work", "cheap"]);
  await page.getByRole("listbox").locator('[role="option"][data-value="cheap"]').click();
  await expect(page.locator("pre")).toContainText("ANTHROPIC_MODEL='cheap'");
  await expect(page.getByText('"auto" lets Helm pick the lane', { exact: false })).toBeVisible();
});

test("the three steps are numbered, one under the other, at every width", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("helm_portal_key", "helm_fixture_key"));
  await mockMe(page);
  await page.route("**/mcp", (route) => route.fulfill({ status: 404 }));
  const box = async (name: string) =>
    (await page.getByRole("heading", { name, level: 2 }).boundingBox()) as {
      x: number;
      y: number;
    };
  for (const width of [390, 820, 1440, 3440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/portal/connect");
    const [one, two, three] = [
      await box("1. Choose a client"),
      await box("2. Apply the configuration"),
      await box("3. Test and verify"),
    ];
    // Same left edge, strictly top to bottom: never a column split of the page.
    expect(Math.abs(two.x - one.x), `${width}: step 2 x`).toBeLessThan(2);
    expect(Math.abs(three.x - one.x), `${width}: step 3 x`).toBeLessThan(2);
    expect(two.y, `${width}: step 2 under 1`).toBeGreaterThan(one.y + 40);
    expect(three.y, `${width}: step 3 under 2`).toBeGreaterThan(two.y + 40);
    // Step 2 is one column too: the commands start at the same left edge, below the key.
    const code = (await page.locator("pre").boundingBox()) as { x: number; y: number };
    const keyRow = (await page.getByText("Your API key", { exact: true }).boundingBox()) as {
      y: number;
    };
    expect(Math.abs(code.x - one.x), `${width}: code x`).toBeLessThan(2);
    expect(code.y, `${width}: code under the key`).toBeGreaterThan(keyRow.y + 20);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      `${width}: no sideways scroll`,
    ).toBe(true);
  }
});

test("the clients are one row of options with their one-line hint, and the pick stays in the URL", async ({
  page,
}) => {
  await page.addInitScript(() => sessionStorage.setItem("helm_portal_key", "helm_fixture_key"));
  await mockMe(page);
  await page.route("**/mcp", (route) => route.fulfill({ status: 404 }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/portal/connect");
  const claude = page.getByTestId("client-claude");
  const sdk = page.getByTestId("client-sdk");
  await expect(claude).toContainText("Terminal coding agent from Anthropic");
  const [a, b] = [await claude.boundingBox(), await sdk.boundingBox()];
  expect(Math.abs((a?.y ?? 0) - (b?.y ?? 99))).toBeLessThan(2);
  await sdk.click();
  await expect(page).toHaveURL(/\/portal\/connect\?client=openai-sdk$/);
  await page.reload();
  await expect(page.getByTestId("client-sdk")).toHaveAttribute("aria-selected", "true");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("client-claude")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test("the sign-in page is one centred form and shows or hides the key", async ({ page }) => {
  await page.goto("/portal/login");
  const key = page.getByTestId("login-key");
  await expect(page.getByRole("heading", { name: "Sign in", level: 1 })).toBeVisible();
  await expect(key).toHaveAttribute("type", "password");
  await key.fill("helm_typed_key");
  await page.getByTestId("login-toggle").click();
  await expect(key).toHaveAttribute("type", "text");
  await page.getByTestId("login-toggle").click();
  await expect(key).toHaveAttribute("type", "password");
  await expect(page.getByTestId("login-submit")).toBeEnabled();
});
