import { expect, test } from "@playwright/test";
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

test("classifier: a tab click stays on that tab and lives in the URL", async ({ page }) => {
  await page.goto(`${BASE}/admin/classifier`);
  const review = page.getByTestId("tab-review");
  await expect(page.getByTestId("tab-rules")).toHaveAttribute("aria-selected", "true");
  await review.click();
  await expect(page).toHaveURL(/[?&]tab=review\b/);
  await page.waitForTimeout(300);
  await expect(review).toHaveAttribute("aria-selected", "true");
});

// Known gaps of the same shallow-routing family, NOT the click revert (the tests above pin the
// click). The `?tab=` / `?section=` pages compare `$page.url.search` with the last value they saw,
// but `replaceState` / `pushState` never move `page.url`, so a later real navigation that lands on
// the same stale search looks "unchanged". Fixing them means reading `location.search` (as the
// providers list does) and teaching the unit-test mocks to move `location` too.
test.fixme("settings: Back follows the address bar to the previous section", async ({ page }) => {
  await page.goto(`${BASE}/admin/settings`);
  await page.getByTestId("settings-nav-privacy").click();
  await expect(page).toHaveURL(/[?&]section=privacy\b/);
  await page.goBack();
  await expect(page.getByTestId("settings-nav-traffic")).toHaveAttribute(
    "aria-current",
    "location",
  );
});

test.fixme("classifier: the sidebar entry returns to the first tab", async ({ page }) => {
  await page.goto(`${BASE}/admin/classifier`);
  await page.getByTestId("tab-review").click();
  await expect(page).toHaveURL(/[?&]tab=review\b/);
  await page.locator('aside a[href$="/admin/classifier"]').click();
  await expect(page).not.toHaveURL(/[?&]tab=/);
  await expect(page.getByTestId("tab-rules")).toHaveAttribute("aria-selected", "true");
});
