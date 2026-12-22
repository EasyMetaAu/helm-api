import { expect, type Page, request as playwrightRequest, test } from "@playwright/test";
import {
  ADMIN_PASSWORD,
  ADMIN_USER,
  basicHeader,
  SEED_KEY_PLAINTEXT,
  SEED_PINNED_TRACE_ID,
  SEED_TRACE_ID,
} from "./fixtures/admin.js";
import { chooseOption } from "./fixtures/select.js";

// e2e.admin — drive the REAL admin UI end-to-end: the Hono gateway serves the
// adapter-static SvelteKit SPA at /admin behind Admin auth; the browser passes
// pre-emptive Basic auth, edits a lane (persisted to the runtime config), and inspects a seeded
// request's decision trail. No front-end stubbing, no direct core access — every
// assertion goes through the built SPA + real gateway (docs/07, docs/11, docs/04).
//
// The `admin` Playwright project supplies a pre-emptive Authorization header so
// page.goto() is authenticated without a browser challenge; the `@noauth` cases
// run in a credential-less project and verify the first-party login redirect.

const BASE = "http://127.0.0.1:8090";
const SEED_MODEL_FILTER = "best_reasoning_model";

async function filterToSeededRequest(page: Page) {
  await page.getByTestId("filter-model").fill(SEED_MODEL_FILTER);
  await page.getByTestId("filter-model").press("Enter");
  // The model filter applies via a client navigation (?model=…) + loader refetch.
  // Wait for it to commit so callers assert against the *filtered* list, never one
  // still settling from a previous filter/reset — that overlap was the flake: a
  // reset's goto('?') and this goto('?model=…') raced, and whichever loader landed
  // last won (the `$effect` then re-synced the input from its data), so the filter
  // silently didn't stick and the seeded row never appeared.
  await expect(page).toHaveURL(/[?&]model=best_reasoning_model\b/);
  // The id cell's href is `/requests/<trace>?from=<list-url>` (the Back-link carries
  // the originating list), so match by substring, not exact suffix.
  return page
    .getByTestId("request-row")
    .filter({ has: page.locator(`a[href*="/requests/${SEED_TRACE_ID}"]`) });
}

// ── 1. Admin auth gate: none / wrong / correct (@noauth project) ─────────────
test.describe("admin auth gate @noauth", () => {
  test("redirects anonymous browser navigation to the login page", async () => {
    const ctx = await playwrightRequest.newContext();
    const res = await ctx.get(`${BASE}/admin`, {
      headers: { Accept: "text/html" },
      maxRedirects: 0,
    });
    expect(res.status()).toBe(302);
    expect(res.headers().location).toBe("/admin/login?next=%2Fadmin");
    expect(res.headers()["www-authenticate"]).toBeUndefined();
    await ctx.dispose();
  });

  test("rejects with 401 on a wrong password", async () => {
    const ctx = await playwrightRequest.newContext();
    const res = await ctx.get(`${BASE}/admin`, {
      headers: { Authorization: basicHeader(ADMIN_USER, "definitely-wrong") },
    });
    expect(res.status()).toBe(401);
    await ctx.dispose();
  });

  test("serves the SPA with 200 on correct credentials", async () => {
    const ctx = await playwrightRequest.newContext();
    const res = await ctx.get(`${BASE}/admin`, {
      headers: { Authorization: basicHeader(ADMIN_USER, ADMIN_PASSWORD) },
    });
    expect(res.status()).toBe(200);
    // The adapter-static SPA shell is the index.html the gateway serves.
    expect((await res.text()).toLowerCase()).toContain("<!doctype html");
    await ctx.dispose();
  });
});

// ── 2. Edit a lane and verify it persists across a reload ────────────────────
test.describe("admin lane editing", () => {
  test("editing a lane primary persists after reload", async ({ page }) => {
    const newPrimary = `e2e_edited_${Date.now()}`;

    await page.goto(`${BASE}/admin/lanes`);
    // The save bar only appears once something is edited, and it is part of the page
    // flow (sticky), never a fixed overlay on top of the lane rows.
    await expect(page.getByTestId("save-bar")).toHaveCount(0);
    // Scope the card by its heading so a lane that merely lists "economy" as a
    // fallback does not also match (the balanced card references economy).
    const card = page
      .getByTestId("lane-card")
      .filter({ has: page.getByRole("heading", { name: "economy", exact: true }) });
    await expect(card).toBeVisible();
    // Lane cards start collapsed to a one-line summary; expand to edit.
    await card.getByTestId("lane-summary").click();

    const primary = card.locator("input[name='primary']");
    await primary.fill(newPrimary);
    await card.getByRole("switch", { name: /show in codex/i }).click();
    await card.getByRole("switch", { name: /show in claude code/i }).click();
    const saveBar = page.getByTestId("save-bar");
    await expect(saveBar).toBeVisible();
    await expect(saveBar).toHaveCSS("position", "sticky");
    const saveButton = saveBar.getByRole("button", { name: /^save$/i });
    await expect(saveButton).toBeInViewport();
    await saveButton.click();

    // The one page-level success indicator appears after the atomic write-back.
    await expect(page.getByTestId("lanes-saved")).toBeVisible();

    // Reload from the gateway: the runtime config kept the edit (docs/04).
    await page.reload();
    const reloaded = page
      .getByTestId("lane-card")
      .filter({ has: page.getByRole("heading", { name: "economy", exact: true }) });
    await expect(reloaded.locator("input[name='primary']")).toHaveValue(newPrimary);
    await reloaded.getByTestId("lane-summary").click();
    await expect(reloaded.getByRole("switch", { name: /show in codex/i })).toBeChecked();
    await expect(reloaded.getByRole("switch", { name: /show in claude code/i })).toBeChecked();
  });
});

test.describe("admin policy editing", () => {
  test("policy save bar appears with a change and stays available on the long form", async ({
    page,
  }) => {
    await page.goto(`${BASE}/admin/policies`);
    await expect(page.getByTestId("save-bar")).toHaveCount(0);
    // Adding a rule is a change: the bar shows the count and sticks to the bottom.
    await page.getByRole("button", { name: /^add policy$/i }).click();
    const saveBar = page.getByTestId("save-bar");
    await expect(saveBar).toBeVisible();
    await expect(saveBar).toHaveCSS("position", "sticky");
    await expect(saveBar.getByTestId("save-bar-count")).toHaveText(/1/);
    const saveButton = saveBar.getByRole("button", { name: /^save$/i });
    await expect(saveButton).toBeInViewport();

    await saveButton.click();
    await expect(page.getByTestId("policies-saved")).toBeVisible();

    // Restore the throwaway config: remove the rule that was just added.
    await page
      .getByTestId("policy-row")
      .last()
      .getByRole("button", { name: /remove/i })
      .click();
    await page
      .getByTestId("save-bar")
      .getByRole("button", { name: /^save$/i })
      .click();
    await expect(page.getByTestId("policies-saved")).toBeVisible();
  });
});

// ── The flat config pages (lanes, routing rules, classification) ───────────────
// A click must STICK and live in the address. These run in a real browser because the bug
// class they guard (a shallow replaceState / pushState leaves `page.url` on the old address,
// so an effect that re-reads it undoes the click) cannot be seen with mocked stores.
test.describe("admin config pages", () => {
  test("classifier: a section click stays on that section and lives in the URL", async ({
    page,
  }) => {
    await page.goto(`${BASE}/admin/classifier`);
    const rules = page.getByTestId("tab-rules");
    const review = page.getByTestId("tab-review");
    await expect(rules).toHaveAttribute("aria-current", "location");

    await review.click();
    await expect(page).toHaveURL(/[?&]section=review\b/);
    // The revert, if there were one, happened a tick after the click.
    await page.waitForTimeout(300);
    await expect(review).toHaveAttribute("aria-current", "location");
    await expect(page).toHaveURL(/[?&]section=review\b/);
    // Both sections are on the one page: the review settings are really in view.
    await expect(page.getByRole("switch", { name: /eval/i })).toBeVisible();

    // Back returns to the rules section.
    await page.goBack();
    await expect(page).not.toHaveURL(/[?&]section=review\b/);
    await expect(rules).toHaveAttribute("aria-current", "location");
  });

  test("classifier: an old ?tab=review link opens the review section and is rewritten", async ({
    page,
  }) => {
    await page.goto(`${BASE}/admin/classifier?tab=review`);
    await expect(page).toHaveURL(/[?&]section=review\b/);
    await expect(page).not.toHaveURL(/[?&]tab=/);
    await expect(page.getByTestId("tab-review")).toHaveAttribute("aria-current", "location");
    // A copied link restores the same section.
    await page.goto(`${BASE}/admin/classifier?section=review`);
    await expect(page.getByTestId("tab-review")).toHaveAttribute("aria-current", "location");
  });

  test("classifier: the rule dimensions show their first rows and a button for the rest", async ({
    page,
  }) => {
    await page.goto(`${BASE}/admin/classifier`);
    const rows = page.getByTestId("dimension-row");
    await expect(rows.first()).toBeVisible();
    const toggle = page.getByTestId("dimensions-toggle");
    // The shipped classifier has more than 12 dimensions that raise complexity: that group
    // shows 12 of them (the lowering group is drawn beside it), and the button opens the rest.
    await expect(page.getByTestId("dimension-group-up").getByTestId("dimension-row")).toHaveCount(
      12,
    );
    await expect(page.getByTestId("dimension-group-down")).toBeVisible();
    const folded = await rows.count();
    await toggle.click();
    expect(await rows.count()).toBeGreaterThan(folded);
    await page.waitForTimeout(300);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
  });

  test("lanes: a lane row opens its editor from anywhere on the row, and +N expands the chain only", async ({
    page,
  }) => {
    await page.goto(`${BASE}/admin/lanes`);
    const card = page
      .getByTestId("lane-card")
      .filter({ has: page.getByRole("heading", { name: "economy", exact: true }) });
    const summary = card.getByTestId("lane-summary");
    await expect(summary).toHaveAttribute("aria-expanded", "false");
    // Click the model chain (not the name): the whole row is the target.
    await card.getByTestId("lane-chain").click({ position: { x: 2, y: 2 } });
    await expect(summary).toHaveAttribute("aria-expanded", "true");
    await card.getByTestId("lane-chain").click({ position: { x: 2, y: 2 } });
    await expect(summary).toHaveAttribute("aria-expanded", "false");

    const more = card.getByTestId("lane-chain-more");
    if ((await more.count()) > 0) {
      await more.click();
      await expect(more).toHaveAttribute("aria-expanded", "true");
      await expect(summary).toHaveAttribute("aria-expanded", "false");
    }
  });

  test("lanes: a long group starts closed behind a Show all button", async ({ page }) => {
    await page.goto(`${BASE}/admin/lanes`);
    const toggles = page.getByTestId("lane-group-toggle");
    // Every group that has a toggle has more than 12 lanes, and starts closed.
    const count = await toggles.count();
    for (let i = 0; i < count; i++) {
      await expect(toggles.nth(i)).toHaveAttribute("aria-expanded", "false");
    }
    if (count > 0) {
      const group = page.getByTestId("lane-group").filter({ has: toggles.first() });
      await expect(group.getByTestId("lane-card")).toHaveCount(0);
      await toggles.first().click();
      await expect(toggles.first()).toHaveAttribute("aria-expanded", "true");
      expect(await group.getByTestId("lane-card").count()).toBeGreaterThan(12);
    }
  });

  test("policies: a rule row opens its editor and the Add policy button sits in the Rules section", async ({
    page,
  }) => {
    await page.goto(`${BASE}/admin/policies`);
    const section = page
      .getByRole("heading", { name: "Rules", level: 2 })
      .locator("xpath=ancestor::*[@data-ui='card'][1]");
    await expect(section.getByRole("button", { name: /^add policy$/i })).toBeVisible();
    const first = page.getByTestId("policy-row").first();
    const toggle = first.getByTestId("policy-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await first.getByTestId("policy-header").click({ position: { x: 2, y: 2 } });
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
  });
});

test.describe("admin row action menu", () => {
  test("the ⋯ menu closes on a click outside it and on Escape", async ({ page }) => {
    await page.goto(`${BASE}/admin/keys`);
    const menu = page.getByTestId("key-menu").first();
    // The menu is a popover in the top layer, so its panel is not inside the row.
    const panel = page.getByTestId("key-actions-panel");

    await menu.click();
    await expect(panel).toBeVisible();
    await page.getByRole("heading", { level: 1 }).click();
    await expect(panel).toBeHidden();

    await menu.click();
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
  });
});

// ── 3. View a seeded request's decision trail ────────────────────────────────
test.describe("admin request debugging", () => {
  test("the seeded request appears in the list and opens its decision chain", async ({ page }) => {
    await page.goto(`${BASE}/admin/requests`);

    // The seeded row is identified by its detail link (carries the trace id) —
    // the list cells show derived columns (decided_by/lane/cost), not the raw id.
    // Other e2e specs run first and add many request rows, so filter to the seeded
    // request's unique served model instead of assuming it remains on page 1.
    const row = await filterToSeededRequest(page);
    await expect(row).toBeVisible();
    // Classification-stage decision layer is shown (decided_by column, Principle 5).
    await expect(row.getByTestId("decided-by")).toHaveText("rules");
    // The request size no longer has a column of its own: it rides the duration cell's
    // instant tooltip.
    await row.getByTestId("cell-performance").hover();
    await expect(page.getByRole("tooltip")).toContainText("1.5 MB");

    // Drill into the detail by deep-linking the trace id (SPA fallback route).
    await page.goto(`${BASE}/admin/requests/${SEED_TRACE_ID}`);
    await expect(page.getByTestId("request-body-size")).toHaveText("1.5 MB");

    // Decision chain blocks must be visible (docs/07): classifier output, lane
    // candidate chain, provider attempts, cost breakdown, trace_id. The routing stage
    // draws them as a diagram; the full step-by-step list opens under it.
    await expect(page.getByTestId("routing-stage")).toBeVisible();
    // A failed or fallen-back request opens the list itself; only open it when it is folded.
    const steps = page.getByTestId("stage-steps-toggle");
    if ((await steps.getAttribute("aria-expanded")) !== "true") await steps.click();
    await expect(page.getByTestId("chain-classifier")).toBeVisible();
    await expect(page.getByTestId("chain-lanes")).toBeVisible();
    await expect(page.getByTestId("chain-attempts")).toBeVisible();
    const bodyText = (await page.locator("body").textContent()) ?? "";
    expect(bodyText).toContain(SEED_TRACE_ID); // trace_id surfaced
    expect(bodyText).toContain("Coding"); // classifier task_type (rendered label; e2e runs in the default en locale)
    expect(bodyText).toContain("premium"); // lane candidate chain head
    expect(bodyText).toContain("best_reasoning_model"); // provider attempt alias
    // cost breakdown block is rendered
    await expect(page.getByText(/cost/i).first()).toBeVisible();

    // A one-candidate chain is a DELIBERATE pin, not a truncated chain. The detail
    // must say WHY, or an operator reads the card as a bug (it was reported as one).
    await page.goto(`${BASE}/admin/requests/${SEED_PINNED_TRACE_ID}`);
    const pinnedSteps = page.getByTestId("stage-steps-toggle");
    if ((await pinnedSteps.getAttribute("aria-expanded")) !== "true") await pinnedSteps.click();
    const lanes = page.getByTestId("chain-lanes");
    await expect(lanes.getByTestId("lane-candidate")).toHaveCount(1);
    await expect(lanes.getByTestId("lane-pin-reason")).toContainText(/continuation/i);

    // The multi-candidate seed keeps NO pin note — the reason line would be noise.
    await page.goto(`${BASE}/admin/requests/${SEED_TRACE_ID}`);
    await expect(page.getByTestId("lane-pin-reason")).toHaveCount(0);
  });
});

// ── 3b. Filter + paginate the request list (real gateway SQL) ────────────────
test.describe("admin request list filtering + pagination", () => {
  test("filters narrow the list and the total reflects the filtered rows", async ({ page }) => {
    await page.goto(`${BASE}/admin/requests`);

    const seededRow = await filterToSeededRequest(page);
    await expect(seededRow).toBeVisible();

    // Filter controls are present. The date range is the shared RangeFilter calendar-day
    // preset row (testid range-<key>); 'today' is the default-active preset. The result
    // filter is a three-way switch (all / succeeded / failures).
    await expect(page.getByTestId("filter-status")).toBeVisible();
    await expect(page.getByTestId("range-today")).toBeVisible();
    // Only the one seeded row exists; the list loads by scrolling, so there is no pager.
    await expect(page.getByTestId("requests-total")).toContainText("1 requests");
    await expect(page.getByTestId("pager-status")).toHaveCount(0);

    // Status=error excludes the seeded ok row → empty state (filtered at the SQL
    // layer; the URL carries the filter).
    await page.getByTestId("filter-status-error").click();
    await expect(page).toHaveURL(/status=error/);
    await expect(page.getByTestId("requests-empty")).toBeVisible();
    await expect(seededRow).toHaveCount(0);
    // The change sticks: nothing re-reads the URL and flips the control, the list or the
    // address back a moment later.
    await page.waitForTimeout(800);
    await expect(page).toHaveURL(/status=error/);
    await expect(page.getByTestId("filter-status-error")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("requests-empty")).toBeVisible();

    // Reset clears every filter; re-apply the seed filter so the assertion stays
    // independent of request rows created by earlier e2e specs. Wait for the reset
    // navigation to land (status param gone) BEFORE re-filtering, so the two gotos
    // never overlap.
    await page.getByTestId("filter-reset").click();
    await expect(page).not.toHaveURL(/status=error/);
    await filterToSeededRequest(page);
    await expect(seededRow).toBeVisible();

    // decided_by=eval excludes the rules-decided seeded row (JSON-path filter).
    // The decision layer lives in the "More filters" popover.
    await page.getByTestId("more-filters").click();
    await page.getByTestId("filter-decided-by-eval").click();
    await expect(page).toHaveURL(/decided_by=eval/);
    await expect(page.getByTestId("requests-empty")).toBeVisible();
    await page.getByTestId("filter-reset").click();
    await expect(page).not.toHaveURL(/decided_by=eval/); // reset navigation committed
    await filterToSeededRequest(page);
    await expect(seededRow).toBeVisible();

    // Model search matches the served/requested model substring; a miss empties it.
    await page.getByTestId("filter-model").fill(SEED_MODEL_FILTER);
    await page.getByTestId("filter-model").press("Enter");
    await expect(seededRow).toBeVisible(); // served model = best_reasoning_model
    await page.getByTestId("filter-model").fill("does-not-exist");
    await page.getByTestId("filter-model").press("Enter");
    await expect(page.getByTestId("requests-empty")).toBeVisible();
  });
});

// ── 4. Redaction smoke: no plaintext API key on the request views ────────────
test.describe("admin redaction smoke", () => {
  test("request list and detail never render a plaintext API key", async ({ page }) => {
    await page.goto(`${BASE}/admin/requests`);
    expect((await page.locator("body").textContent()) ?? "").not.toContain(SEED_KEY_PLAINTEXT);

    await page.goto(`${BASE}/admin/requests/${SEED_TRACE_ID}`);
    expect((await page.locator("body").textContent()) ?? "").not.toContain(SEED_KEY_PLAINTEXT);
  });
});

// ── 5. System Settings: read + persist a runtime-mutable setting ─────────────
test.describe("admin system settings", () => {
  test("renders the settings page and persists a capture mode across reloads", async ({ page }) => {
    await page.goto(`${BASE}/admin/settings`);
    await expect(page.getByTestId("capture-mode")).toBeVisible();
    await expect(page.getByTestId("log-level")).toBeVisible();

    // Session transcript capture is the default; switch to metadata only and save.
    const captureMode = page.getByTestId("capture-mode");
    await expect(captureMode).toHaveAttribute("data-value", "session");
    await chooseOption(captureMode, "none");
    await page
      .getByTestId("save-bar")
      .getByRole("button", { name: /^save$/i })
      .click();
    await expect(page.getByRole("status")).toBeVisible(); // "Saved" badge

    // Re-load: the persisted (config_kv) value is reflected.
    await page.goto(`${BASE}/admin/settings`);
    await expect(page.getByTestId("capture-mode")).toHaveAttribute("data-value", "none");

    // Restore the default so the throwaway DB doesn't affect other specs.
    await chooseOption(page.getByTestId("capture-mode"), "session");
    await page
      .getByTestId("save-bar")
      .getByRole("button", { name: /^save$/i })
      .click();
    await expect(page.getByRole("status")).toBeVisible();
  });
});

test.describe("per-key request-content storage", () => {
  test("an explicit key mode overrides global metadata-only; null inherits it", async () => {
    const admin = await playwrightRequest.newContext({
      baseURL: BASE,
      extraHTTPHeaders: { Authorization: basicHeader(ADMIN_USER, ADMIN_PASSWORD) },
    });
    const current = await admin.get("/admin/api/settings");
    expect(current.ok()).toBeTruthy();
    const originalSettings = await current.json();
    let keyId: string | undefined;
    let api: Awaited<ReturnType<typeof playwrightRequest.newContext>> | undefined;

    try {
      const metadataOnly = await admin.put("/admin/api/settings", {
        data: { ...originalSettings, capture_payloads: false, capture_sessions: false },
      });
      expect(metadataOnly.ok()).toBeTruthy();

      const created = await admin.post("/admin/api/keys", {
        data: {
          role: "user",
          name: "e2e per-key content override",
          request_content_mode: "payload",
        },
      });
      expect(created.status()).toBe(201);
      const minted = (await created.json()) as { key_id: string; plaintext: string };
      keyId = minted.key_id;
      api = await playwrightRequest.newContext({
        baseURL: BASE,
        extraHTTPHeaders: {
          Authorization: `Bearer ${minted.plaintext}`,
          "Content-Type": "application/json",
        },
      });

      const first = await api.post("/v1/chat/completions", {
        data: {
          model: "auto",
          messages: [{ role: "user", content: "hi from per-key payload e2e" }],
        },
      });
      expect(first.ok()).toBeTruthy();

      let requestIds: string[] = [];
      await expect
        .poll(async () => {
          const requests = await admin.get(`/admin/api/requests?key_id=${keyId}&pageSize=10`);
          const body = (await requests.json()) as { items: Array<{ request_id: string }> };
          requestIds = body.items.map((item) => item.request_id);
          return requestIds.length;
        })
        .toBeGreaterThanOrEqual(1);
      // Global is metadata-only, but the key's explicit `payload` mode is the
      // highest authority, so this request IS captured.
      const captured = await admin.get(`/admin/api/requests/${requestIds[0]}/payload?part=meta`);
      expect(await captured.json()).toMatchObject({ captured: true });

      const cleared = await admin.patch(`/admin/api/keys/${keyId}`, {
        data: { request_content_mode: null },
      });
      expect(cleared.ok()).toBeTruthy();
      const key = await admin.get(`/admin/api/keys/${keyId}`);
      expect(await key.json()).toMatchObject({ request_content_mode: null });

      const second = await api.post("/v1/chat/completions", {
        data: {
          model: "auto",
          messages: [{ role: "user", content: "hi after clearing per-key payload e2e" }],
        },
      });
      expect(second.ok()).toBeTruthy();
      await expect
        .poll(async () => {
          const requests = await admin.get(`/admin/api/requests?key_id=${keyId}&pageSize=10`);
          const body = (await requests.json()) as { items: Array<{ request_id: string }> };
          requestIds = body.items.map((item) => item.request_id);
          return requestIds.length;
        })
        .toBeGreaterThanOrEqual(2);
      // Cleared to null → inherits the live global (metadata-only) → not captured.
      const inherited = await admin.get(`/admin/api/requests/${requestIds[0]}/payload?part=meta`);
      expect(await inherited.json()).toMatchObject({ captured: false });
    } finally {
      await api?.dispose();
      if (keyId !== undefined) {
        await admin.delete(`/admin/api/keys/${keyId}`);
        await admin.delete(`/admin/api/keys/${keyId}?purge=true`);
      }
      await admin.put("/admin/api/settings", { data: originalSettings });
      await admin.dispose();
    }
  });
});

// ── 6. Payload view ───────────────────────────────────────────────────────────
test.describe("admin request payload view", () => {
  test("loads a captured body larger than the server decode chunk", async ({ page }) => {
    await page.goto(`${BASE}/admin/requests/${SEED_TRACE_ID}`);
    await page.getByTestId("request-view-raw").click();
    await page.getByTestId("load-request-body").click();
    await expect(page.getByTestId("request-body")).toContainText("payload-tail");
  });

  test("shows a no-session notice when no payload or Session ID was captured", async ({ page }) => {
    await page.route(`**/admin/api/requests/${SEED_TRACE_ID}/payload?part=meta`, async (route) =>
      route.fulfill({
        contentType: "application/json",
        body: '{"captured":false,"source":"unavailable","reason":"no_session"}',
      }),
    );
    await page.goto(`${BASE}/admin/requests/${SEED_TRACE_ID}`);
    await expect(page.getByTestId("payload-summary")).toContainText(/no captured Session ID/i);
  });

  test("does not offer transcript loading when the request is absent from its recorded Session", async ({
    page,
  }) => {
    await page.route(`**/admin/api/requests/${SEED_TRACE_ID}/payload?part=meta`, async (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          captured: false,
          source: "unavailable",
          reason: "session_unavailable",
        }),
      }),
    );

    await page.goto(`${BASE}/admin/requests/${SEED_TRACE_ID}`);
    await expect(page.getByTestId("payload-summary")).toContainText(
      /session transcript is unavailable/i,
    );
    await expect(page.getByTestId("load-transcript")).toHaveCount(0);
  });

  test("rebuilds a too-large transcript without a duplicate Session panel", async ({ page }) => {
    await page.route(`**/admin/api/requests/${SEED_TRACE_ID}/payload?part=meta`, async (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          captured: false,
          source: "unavailable",
          reason: "session_recovery_limited",
          browser_recoverable: true,
        }),
      }),
    );
    // The raw-revision stream the browser walks to rebuild the transcript locally.
    // One root revision -> a single-message request body, no further pages.
    await page.route(`**/admin/api/requests/${SEED_TRACE_ID}/session-revisions*`, async (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          captured: true,
          sessionRef: "session-e2e",
          targetRequestId: SEED_TRACE_ID,
          nextSequence: null,
          revisions: [
            {
              requestId: SEED_TRACE_ID,
              sequence: 1,
              createdAt: 1_786_327_200_000,
              parentRequestId: null,
              retainCount: 0,
              requestDeltaJson: '[{"role":"user","content":"rebuilt-in-browser"}]',
              requestEnvelopeJson: '{"model":"auto","messages":[]}',
              responseId: null,
              responseJson: '{"ok":"rebuilt-response"}',
            },
          ],
        }),
      }),
    );

    await page.goto(`${BASE}/admin/requests/${SEED_TRACE_ID}`);
    await expect(page.getByTestId("payload-summary")).toContainText(
      /too large to rebuild on the server/i,
    );
    // The server-side payload-part buttons and body lenses stay lazy until rebuilding.
    await expect(page.getByTestId("load-conversation")).toHaveCount(0);
    await expect(page.getByTestId("load-request-body")).toHaveCount(0);
    await expect(page.getByTestId("request-view-raw")).toHaveCount(0);

    await page.getByTestId("load-transcript").click();
    // Client rebuilding uses the same Conversation/Raw lenses as server recovery.
    await expect(page.getByTestId("conversation")).toContainText("rebuilt-in-browser");
    await page.getByTestId("request-view-raw").click();
    await expect(page.getByTestId("request-body")).toContainText("rebuilt-in-browser");
    await page.getByTestId("tab-response").click();
    await expect(page.getByTestId("response-body")).toContainText("rebuilt-response");
    await expect(page.getByTestId("session-timeline")).toHaveCount(0);
  });
});

test("client policy persists through the admin UI and gates the public API", async ({ page }) => {
  const admin = await playwrightRequest.newContext({
    baseURL: BASE,
    extraHTTPHeaders: { Authorization: basicHeader(ADMIN_USER, ADMIN_PASSWORD) },
  });
  let keyId: string | undefined;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    const created = await admin.post("/admin/api/keys", {
      data: { name: "e2e client policy", role: "user" },
    });
    expect(created.status()).toBe(201);
    const minted = (await created.json()) as { key_id: string; plaintext: string };
    keyId = minted.key_id;
    await page.goto(`${BASE}/admin/keys`);
    const row = page.locator("tr").filter({ hasText: "e2e client policy" });
    await row.getByTestId("key-menu").click();
    await page
      .getByTestId("key-actions-panel")
      .getByRole("button", { name: "Edit", exact: true })
      .click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Restrict clients", { exact: true }).check({ force: true });
    await dialog.getByLabel("Codex App", { exact: true }).check({ force: true });
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog).toBeHidden();
    const readback = await admin.get(`/admin/api/keys/${keyId}`);
    expect((await readback.json()).client_policy).toEqual({ allowed_clients: ["codex_app"] });
    const api = await playwrightRequest.newContext({
      baseURL: BASE,
      extraHTTPHeaders: { Authorization: `Bearer ${minted.plaintext}` },
    });
    try {
      expect((await api.get("/v1/models", { headers: { "User-Agent": "curl/8" } })).status()).toBe(
        403,
      );
      expect(
        (
          await api.get("/v1/models", { headers: { "User-Agent": "Codex Desktop/0.162.0" } })
        ).status(),
      ).toBe(200);
      expect(
        (await api.get("/portal/api/me", { headers: { "User-Agent": "curl/8" } })).status(),
      ).toBe(200);
      await page.reload();
      await row.getByTestId("key-menu").click();
      await page
        .getByTestId("key-actions-panel")
        .getByRole("button", { name: "Edit", exact: true })
        .click();
      await expect(dialog.getByLabel("Restrict clients", { exact: true })).toBeChecked();
      await expect(dialog.getByLabel("Codex App", { exact: true })).toBeChecked();
      await page.screenshot({ path: "/tmp/helm-client-policy-desktop.png" });
      await dialog.getByLabel("Restrict clients", { exact: true }).uncheck({ force: true });
      await dialog.getByRole("button", { name: "Save changes" }).click();
      await expect(dialog).toBeHidden();
      expect((await api.get("/v1/models", { headers: { "User-Agent": "curl/8" } })).status()).toBe(
        200,
      );
    } finally {
      await api.dispose();
    }
    expect(errors).toEqual([]);
  } finally {
    if (keyId) {
      await admin.delete(`/admin/api/keys/${keyId}`);
      await admin.delete(`/admin/api/keys/${keyId}?purge=true`);
    }
    await admin.dispose();
  }
});

test("admin disables and re-enables an API key without changing its secret", async ({
  page,
  request,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.addInitScript(() => localStorage.setItem("helm_admin_locale", "zh-hans"));
  const created = await request.post(`${BASE}/admin/api/keys`, {
    data: { role: "user", name: "Temporary access" },
  });
  expect(created.status()).toBe(201);
  const key = (await created.json()) as { key_id: string; plaintext: string };
  const checkAuth = () =>
    request.get(`${BASE}/v1/models`, { headers: { Authorization: `Bearer ${key.plaintext}` } });
  try {
    expect((await checkAuth()).status()).toBe(200);
    await page.goto(`${BASE}/admin/keys`);
    await expect(page).toHaveTitle(/Helm/i);
    const row = page.getByTestId("key-row").filter({ hasText: "Temporary access" });
    // Pause and resume live in the row's ⋯ menu (a popover outside the row).
    const menuItem = (name: string) =>
      page.getByTestId("key-actions-panel").getByRole("button", { name, exact: true });
    await row.getByTestId("key-menu").click();
    await menuItem("禁用").click();
    await expect(row.getByText("已禁用", { exact: true })).toBeVisible();
    expect((await checkAuth()).status()).toBe(401);
    const headers = { Authorization: `Bearer ${key.plaintext}` };
    for (const path of ["/v1/chat/completions", "/v1/messages", "/v1/responses"]) {
      expect((await request.post(`${BASE}${path}`, { headers, data: {} })).status()).toBe(401);
    }
    expect((await request.get(`${BASE}/portal/api/me`, { headers })).status()).toBe(401);
    await page.reload();
    await expect(row.getByText("已禁用", { exact: true })).toBeVisible();
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("key-disabled.png"), fullPage: false });
    await row.getByTestId("key-menu").click();
    await menuItem("启用").click();
    await expect(row.getByText("已禁用", { exact: true })).toBeHidden();
    expect((await checkAuth()).status()).toBe(200);
    await page.reload();
    await expect(row.getByText("已禁用", { exact: true })).toBeHidden();
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath("key-enabled.png"), fullPage: false });
    await page.setViewportSize({ width: 390, height: 844 });
    await row.scrollIntoViewIfNeeded();
    // On a phone the row still shows its ⋯ menu button inside the screen.
    await expect(row.getByTestId("key-menu")).toBeInViewport();
    await expect(page.locator("vite-error-overlay")).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("key-mobile.png"), fullPage: false });
    expect(errors).toEqual([]);
  } finally {
    await request.delete(`${BASE}/admin/api/keys/${key.key_id}`);
    await request.delete(`${BASE}/admin/api/keys/${key.key_id}?purge=true`);
  }
});

test("memory list shows the numbers, the memory spaces and the keys, with the operating details closed", async ({
  page,
}) => {
  await page.goto("/admin/memory");
  await expect(page.getByTestId("memory-stat-facts")).toBeVisible();
  await expect(page.getByTestId("memory-spaces")).toBeVisible();
  await expect(page.getByTestId("memory-keys")).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect via MCP" })).toBeVisible();
  // The operating details are for troubleshooting: closed at first, and the choice is
  // remembered on this browser.
  const toggle = page.getByTestId("memory-status-toggle");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await page.reload();
  await expect(page.getByTestId("memory-status-toggle")).toHaveAttribute("aria-expanded", "true");
  // An old ?tab=key link still lands on the keys.
  await page.goto("/admin/memory?tab=key");
  await expect(page.getByTestId("memory-keys")).toBeInViewport();
});

test("memory drill-down: a scope row opens its page; search, edit and delete work and live in the URL", async ({
  page,
  request,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const project = `e2e-memory-ui-${Date.now()}`;
  // 30 facts so the table needs more than one batch (25) to show them all.
  for (let i = 0; i < 30; i++) {
    const res = await request.post(`${BASE}/admin/api/memory/facts?projectId=${project}`, {
      data: {
        subjectText: `subject ${String(i).padStart(2, "0")}`,
        factText: `${i === 7 ? "needle " : ""}fact number ${i} about ${project}`,
      },
    });
    expect(res.status()).toBe(201);
  }
  await page.goto(`${BASE}/admin/memory`);
  // The list is a grid of cards: the whole card is the link to the memory space's page.
  const row = page.getByTestId("scope-row").filter({ hasText: project });
  await expect(row).toBeVisible();
  await row.click();
  await expect(page).toHaveURL(new RegExp(`/admin/memory\\?scope=.*${project}`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(project);
  // No list on this page, and no side-by-side panes.
  await expect(page.getByTestId("scope-row")).toHaveCount(0);

  // Facts load a batch at a time and more as the table scrolls into view.
  const rows = page.getByTestId("fact-row");
  await expect(rows).toHaveCount(25);
  await rows.last().scrollIntoViewIfNeeded();
  await expect(rows).toHaveCount(30);

  // Search is live and lives in the URL; a copied link restores it.
  await page.getByLabel("Search facts").fill("needle");
  await expect(page).toHaveURL(/[?&]q=needle/);
  await expect(rows).toHaveCount(1);
  await page.reload();
  await expect(page.getByLabel("Search facts")).toHaveValue("needle");
  await expect(rows).toHaveCount(1);

  // A click on the row opens the edit dialog; delete is in the row menu.
  await rows.first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await rows.first().getByTestId("fact-menu").click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(rows).toHaveCount(0);

  // Back returns to the list (the search replaced its history entry, so one step).
  await page.goBack();
  await expect(page).toHaveURL(/\/admin\/memory$/);
  await expect(page.getByTestId("scope-row").first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("keys: search narrows the list, a row opens the key page, and its tabs live in the URL", async ({
  page,
  request,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const name = `e2e key page ${Date.now()}`;
  const created = await request.post(`${BASE}/admin/api/keys`, {
    data: { role: "user", name, allowed_lanes: ["economy"] },
  });
  expect(created.status()).toBe(201);
  const key = (await created.json()) as { key_id: string };
  try {
    await page.goto(`${BASE}/admin/keys`);
    await page.getByTestId("keys-search").fill(name);
    await expect(page.getByTestId("key-row")).toHaveCount(1);
    // The search is in the URL, and a restricted key shows its limit as a small tag.
    await expect(page).toHaveURL(/[?&]q=/);
    await expect(page.getByTestId("key-row").getByTestId("key-tags")).toContainText("economy");
    await expect(page.getByTestId("key-row").getByRole("button")).toHaveCount(1);

    // Clicking anywhere on the row opens the key's own page.
    await page.getByTestId("key-row").getByText(/helm_/).click();
    await expect(page).toHaveURL(new RegExp(`/admin/keys/${key.key_id}$`));
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(
      page.getByTestId("key-action-bar").getByRole("button", { name: "Edit" }),
    ).toBeVisible();

    await page.getByTestId("key-tab-requests").click();
    await expect(page).toHaveURL(/section=requests/);
    await expect(page.getByTestId("key-requests")).toBeVisible();
    await page.getByTestId("key-tab-usage").click();
    await expect(page).toHaveURL(/section=usage/);
    // A key with no traffic gets one friendly message, not a wall of zero cards.
    await expect(page.getByTestId("key-usage-empty")).toBeVisible();
    await page.reload();
    // The link restores the view: it lands on the usage section. (On a page this short the
    // scroll spy may then move the highlight to the last section, so the highlight is not asserted.)
    await expect(page).toHaveURL(/section=/);
    await expect(page.getByTestId("key-usage-empty")).toBeInViewport();
    expect(errors).toEqual([]);
  } finally {
    await request.delete(`${BASE}/admin/api/keys/${key.key_id}`);
    await request.delete(`${BASE}/admin/api/keys/${key.key_id}?purge=true`);
  }
});

test("keys: the create dialog keeps its buttons in view and picks lanes from a searchable list", async ({
  page,
  request,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  const name = `e2e lane picker ${Date.now()}`;
  await page.goto(`${BASE}/admin/keys`);
  await page.getByRole("button", { name: "New key", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create API key" });
  await expect(dialog.getByTestId("lane-picker-all")).toBeVisible();
  // Open every optional section: the dialog must not grow past the screen.
  for (const summary of await dialog.locator("summary").all()) await summary.click();
  const box = await dialog.boundingBox();
  expect(box?.y ?? -1).toBeGreaterThanOrEqual(0);
  expect((box?.y ?? 0) + (box?.height ?? 9999)).toBeLessThanOrEqual(900);
  await expect(dialog.getByTestId("modal-header")).toBeInViewport();
  await expect(dialog.getByRole("button", { name: "Create key", exact: true })).toBeInViewport();

  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByTestId("lane-picker-open").click();
  await page.getByTestId("lane-search").fill("econ");
  await page.getByTestId("lane-options").getByText("economy", { exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(dialog.getByTestId("lane-chip")).toHaveCount(1);
  await dialog.getByRole("button", { name: "Create key", exact: true }).click();
  await expect(dialog.getByTestId("plaintext-reveal")).toBeVisible();
  await dialog.getByRole("button", { name: "I saved it" }).click();

  await page.getByTestId("keys-search").fill(name);
  await expect(page.getByTestId("key-row")).toHaveCount(1);
  await expect(page.getByTestId("key-row").getByTestId("key-tags")).toContainText("economy");
  const list = (await (await request.get(`${BASE}/admin/api/keys`)).json()) as Array<{
    key_id: string;
    name: string | null;
    allowed_lanes: string[] | null;
  }>;
  const made = list.find((row) => row.name === name);
  expect(made?.allowed_lanes).toEqual(["economy"]);
  expect(errors).toEqual([]);
  if (made) {
    await request.delete(`${BASE}/admin/api/keys/${made.key_id}`);
    await request.delete(`${BASE}/admin/api/keys/${made.key_id}?purge=true`);
  }
});
