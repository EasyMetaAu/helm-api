import { expect, test } from "@playwright/test";
import { SEED_TRACE_ID } from "./fixtures/admin.js";
import { chooseOption } from "./fixtures/select.js";

// e2e.admin-url-state — a click that changes a list filter or a section must STAY changed.
// These run in a real browser against the built SPA because the bug they guard cannot be
// seen in a unit test: SvelteKit's `replaceState` / `pushState` re-emit `$page` with the OLD
// url (only `page.state` changes), so an effect that "restores" local state from `$page.url`
// reads the stale address and undoes the click in the same tick. Vitest mocks `$app/stores`,
// so only the real router shows it.
//
// Runs in the `admin` Playwright project (pre-emptive Basic auth), see playwright.config.ts.

const BASE = "http://127.0.0.1:8090";

test("providers: a type tab and a status filter apply, stay applied, and live in the URL", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${BASE}/admin/providers`);

  const all = page.getByTestId("provider-type-all");
  const subscription = page.getByTestId("provider-type-subscription");
  const apiKey = page.getByTestId("provider-type-key");
  const accounts = page.getByTestId("provider-account-cell");

  // The mock gateway keys a few API-key providers, so "All" has rows.
  await expect(all).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => accounts.count()).toBeGreaterThan(0);

  // Subscription tab: selected, in the URL, and the API-key-only rows are gone.
  await subscription.click();
  await expect(page).toHaveURL(/[?&]type=subscription\b/);
  await expect(subscription).toHaveAttribute("aria-selected", "true");
  await expect(all).toHaveAttribute("aria-selected", "false");
  await expect(accounts).toHaveCount(0);
  // It must still be selected a moment later: the revert happened one tick after the click.
  await page.waitForTimeout(300);
  await expect(subscription).toHaveAttribute("aria-selected", "true");

  // API-key tab brings the rows back.
  await apiKey.click();
  await expect(page).toHaveURL(/[?&]type=key\b/);
  await expect(apiKey).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => accounts.count()).toBeGreaterThan(0);

  // Status select: the value sticks and reaches the URL.
  const status = page.getByRole("combobox", { name: "Status" });
  await chooseOption(status, "paused");
  await expect(page).toHaveURL(/[?&]status=paused\b/);
  await expect(status).toHaveAttribute("data-value", "paused");
  await page.waitForTimeout(300);
  await expect(status).toHaveAttribute("data-value", "paused");
  await expect(page).toHaveURL(/[?&]type=key\b/);

  // Sort select too.
  const sort = page.getByRole("combobox", { name: "Sort by" });
  await chooseOption(sort, "used");
  await expect(page).toHaveURL(/[?&]sort=used\b/);
  await page.waitForTimeout(300);
  await expect(sort).toHaveAttribute("data-value", "used");

  // Back restores the previous filters (the real URL change still reaches the page).
  await page.goBack();
  await expect(page).not.toHaveURL(/[?&]sort=used\b/);
  expect(errors).toEqual([]);
});

test("providers: coming back from another page keeps the filters in the address", async ({
  page,
}) => {
  await page.goto(`${BASE}/admin/providers`);
  await page.getByTestId("provider-type-key").click();
  await expect(page).toHaveURL(/[?&]type=key\b/);
  // A client-side move to another page and back (the same history the browser back button uses).
  await page.getByRole("link", { name: "Lanes" }).first().click();
  await expect(page).toHaveURL(/\/admin\/lanes/);
  await page.goBack();
  await expect(page).toHaveURL(/[?&]type=key\b/);
  await expect(page.getByTestId("provider-type-key")).toHaveAttribute("aria-selected", "true");

  // The sidebar entry returns to the module's entry page: filters cleared, not kept.
  await page.getByRole("link", { name: "Providers" }).first().click();
  await expect(page).not.toHaveURL(/[?&]type=/);
  await expect(page.getByTestId("provider-type-all")).toHaveAttribute("aria-selected", "true");
});

test("providers: a copied filter link restores the filters on load", async ({ page }) => {
  await page.goto(`${BASE}/admin/providers?type=subscription&status=ok`);
  await expect(page.getByTestId("provider-type-subscription")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(page.getByRole("combobox", { name: "Status" })).toHaveAttribute("data-value", "ok");
});

test("keys: the status filter and sort stay applied and live in the URL", async ({ page }) => {
  await page.goto(`${BASE}/admin/keys`);
  const revoked = page.getByTestId("keys-status-revoked");
  await revoked.click();
  await expect(page).toHaveURL(/[?&]status=revoked\b/);
  await page.waitForTimeout(300);
  await expect(revoked).toHaveAttribute("aria-checked", "true");

  await chooseOption(page.getByTestId("keys-sort"), "name");
  await expect(page).toHaveURL(/[?&]sort=name\b/);
  await page.waitForTimeout(300);
  await expect(page.getByTestId("keys-sort")).toHaveAttribute("data-value", "name");
  await expect(revoked).toHaveAttribute("aria-checked", "true");
});

test("settings: a section click stays on that section and lives in the URL", async ({ page }) => {
  await page.goto(`${BASE}/admin/settings`);
  const privacy = page.getByTestId("settings-nav-privacy");
  await privacy.click();
  await expect(page).toHaveURL(/[?&]section=privacy\b/);
  await page.waitForTimeout(300);
  await expect(privacy).toHaveAttribute("aria-current", "location");
  await expect(page).toHaveURL(/[?&]section=privacy\b/);
});

test("classifier: a section click stays on that section and lives in the URL", async ({ page }) => {
  await page.goto(`${BASE}/admin/classifier`);
  const review = page.getByTestId("tab-review");
  await expect(page.getByTestId("tab-rules")).toHaveAttribute("aria-current", "location");
  await review.click();
  await expect(page).toHaveURL(/[?&]section=review\b/);
  await page.waitForTimeout(300);
  await expect(review).toHaveAttribute("aria-current", "location");
  await expect(page).toHaveURL(/[?&]section=review\b/);
});

test("classifier: Back and Forward follow the address bar between sections", async ({ page }) => {
  await page.goto(`${BASE}/admin/classifier`);
  const rules = page.getByTestId("tab-rules");
  const review = page.getByTestId("tab-review");
  await review.click();
  await expect(page).toHaveURL(/[?&]section=review\b/);
  await page.goBack();
  await expect(rules).toHaveAttribute("aria-current", "location");
  await expect(page).not.toHaveURL(/[?&]section=review\b/);
  await page.goForward();
  await expect(review).toHaveAttribute("aria-current", "location");
});

// Back/forward and the sidebar entry must follow the ADDRESS BAR. The pages read `location`, not
// `$page.url`, because the shallow `replaceState` / `pushState` never move `page.url`: a Back that
// lands on the search the page last saw looks "unchanged" to a `$page.url` comparison.
test("settings: Back and Forward follow the address bar between sections", async ({ page }) => {
  await page.goto(`${BASE}/admin/settings`);
  const first = page.getByTestId("settings-nav-traffic");
  const privacy = page.getByTestId("settings-nav-privacy");
  await privacy.click();
  await expect(page).toHaveURL(/[?&]section=privacy\b/);
  await page.goBack();
  await expect(first).toHaveAttribute("aria-current", "location");
  await page.goForward();
  await expect(privacy).toHaveAttribute("aria-current", "location");
});

test("settings: the sidebar entry returns to the first section", async ({ page }) => {
  await page.goto(`${BASE}/admin/settings`);
  await page.getByTestId("settings-nav-privacy").click();
  await expect(page).toHaveURL(/[?&]section=privacy\b/);
  await page.locator('aside a[href$="/admin/settings"]').click();
  await expect(page).not.toHaveURL(/[?&]section=/);
  await expect(page.getByTestId("settings-nav-traffic")).toHaveAttribute(
    "aria-current",
    "location",
  );
});

test("classifier: the sidebar entry returns to the first section", async ({ page }) => {
  await page.goto(`${BASE}/admin/classifier`);
  await page.getByTestId("tab-review").click();
  await expect(page).toHaveURL(/[?&]section=review\b/);
  await page.locator('aside a[href$="/admin/classifier"]').click();
  await expect(page).not.toHaveURL(/[?&]section=/);
  await expect(page.getByTestId("tab-rules")).toHaveAttribute("aria-current", "location");
});

test("key page: a section pushed to history follows Back, and the sidebar leaves for the list", async ({
  page,
  request,
}) => {
  const created = await request.post(`${BASE}/admin/api/keys`, {
    data: { role: "user", name: `e2e url state ${Date.now()}`, allowed_lanes: ["economy"] },
  });
  expect(created.status()).toBe(201);
  const key = (await created.json()) as { key_id: string };
  try {
    await page.goto(`${BASE}/admin/keys/${key.key_id}`);
    const overview = page.getByTestId("key-tab-overview");
    await expect(overview).toHaveAttribute("aria-current", "location");
    await page.getByTestId("key-tab-requests").click();
    await expect(page).toHaveURL(/[?&]section=requests\b/);
    await page.getByTestId("key-tab-usage").click();
    await expect(page).toHaveURL(/[?&]section=usage\b/);
    // Back goes to the section before it, and the highlight follows the address bar.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]section=requests\b/);
    await expect(page.getByTestId("key-tab-requests")).toHaveAttribute("aria-current", "location");

    // The sidebar entry leaves the key page for the key list, with no section left over.
    await page.locator('aside a[href$="/admin/keys"]').click();
    await expect(page).toHaveURL(/\/admin\/keys$/);
    await expect(page.getByTestId("keys-toolbar")).toBeVisible();
    // Back to the key page lands on the section the address bar shows.
    await page.goBack();
    await expect(page).toHaveURL(/[?&]section=requests\b/);
    await expect(page.getByTestId("key-tab-requests")).toHaveAttribute("aria-current", "location");
  } finally {
    await request.delete(`${BASE}/admin/api/keys/${key.key_id}`);
    await request.delete(`${BASE}/admin/api/keys/${key.key_id}?purge=true`);
  }
});

test("request page: the chosen tab survives leaving for the list and coming back", async ({
  page,
}) => {
  await page.goto(`${BASE}/admin/requests/${SEED_TRACE_ID}`);
  const response = page.getByTestId("tab-response");
  await response.click();
  await expect(page).toHaveURL(/[?&]tab=response\b/);
  await expect(response).toHaveAttribute("aria-selected", "true");
  // The sidebar entry opens the request list (a different page), not the detail with a tab.
  await page.locator('aside a[href$="/admin/requests"]').click();
  await expect(page).toHaveURL(/\/admin\/requests$/);
  await page.goBack();
  await expect(page).toHaveURL(/[?&]tab=response\b/);
  await expect(page.getByTestId("tab-response")).toHaveAttribute("aria-selected", "true");
});
