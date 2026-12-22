import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const layout = readFileSync(
  new URL("../routes/+layout.svelte", import.meta.url),
  "utf8",
);
const keyMenu = readFileSync(
  new URL("./components/KeyMenu.svelte", import.meta.url),
  "utf8",
);
const keyMenuPanel = readFileSync(
  new URL("./components/KeyMenuPanel.svelte", import.meta.url),
  "utf8",
);

describe("Portal layout", () => {
  it("is the shared AppShell, the same frame as the admin", () => {
    expect(layout).toContain("<AppShell");
    expect(layout).toContain('testid="portal-shell"');
    // No second copy of the old portal frame.
    expect(layout).not.toContain("<header");
    expect(layout).not.toContain("<nav");
    expect(layout).not.toContain("<LocaleSwitcher");
  });

  it("lets page content fill the window instead of capping it on wide screens", () => {
    expect(layout).not.toContain("max-w-[1600px]");
    expect(layout).not.toContain("mx-auto max-w");
  });

  it("feeds the shell from the one grouped PORTAL_NAV_GROUPS list", () => {
    expect(layout).toContain("PORTAL_NAV_GROUPS");
    expect(layout).toContain("PORTAL_TAB_SEGS");
    expect(layout).toContain("PORTAL_SIDEBAR_STORAGE_KEY");
  });

  it("shows the breadcrumbs of a request in the shared top bar", () => {
    expect(layout).toContain("buildPortalCrumbs");
    expect(layout).toContain('searchParams.get("from")');
  });

  it("follows route changes with the shared progress bar and skeleton", () => {
    expect(layout).toContain("$navigating");
    expect(layout).toContain("skeletonVariant");
  });

  it("keeps the auth guard and renders the sign-in page without the shell", () => {
    expect(layout).toContain("onLoginRoute || !$apiKey");
    expect(layout).toContain("`${base}/login`");
  });

  it("puts the key identity button in the right cluster and the same menu in the More sheet", () => {
    expect(layout).toMatch(/snippet right\(\)[\s\S]*?<KeyMenu \/>/);
    expect(layout).toMatch(/snippet moreMenu\(\)[\s\S]*?<KeyMenuPanel \/>/);
  });
});

describe("Portal key menu", () => {
  it("is the shared account menu button with the short fingerprint", () => {
    expect(keyMenu).toContain("<AccountMenu");
    expect(keyMenu).toContain("shortKeyFingerprint");
    expect(keyMenu).toContain('testid="key-menu"');
  });

  it("holds the key, the shared language grid, the version and a red sign out", () => {
    expect(keyMenuPanel).toContain("keyFingerprint($apiKey)");
    expect(keyMenuPanel).toContain("<LanguageGrid");
    expect(keyMenuPanel).toContain("getVersion");
    expect(keyMenuPanel).toContain("clearKey");
    expect(keyMenuPanel).toContain('$t("Sign out")');
    expect(keyMenuPanel).toContain("text-danger");
  });
});
