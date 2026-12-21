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

describe("Portal layout", () => {
  it("lets page content fill the window instead of capping it on wide screens", () => {
    expect(layout).not.toContain("max-w-[1600px]");
    expect(layout).not.toContain("mx-auto max-w");
  });

  it("renders the top nav and the phone tab bar from the one PORTAL_NAV list", () => {
    expect(layout).toContain("PORTAL_NAV");
    expect(layout.match(/\{#each PORTAL_NAV/g)?.length).toBe(2);
  });

  it("shows the top nav from 640px and replaces the hamburger drawer", () => {
    expect(layout).toMatch(/<nav[^>]*hidden[^>]*sm:flex/);
    expect(layout).not.toContain("navOpen");
    expect(layout).not.toContain("clickOutside");
    expect(layout).not.toContain('aria-label={$t("Menu")}');
  });

  it("highlights the active item like the admin: brand-soft background and ink text, not a solid pill", () => {
    expect(layout).toContain("bg-brand-soft");
    expect(layout).toContain("text-ink");
    expect(layout).not.toContain("bg-indigo-600");
    expect(layout).not.toContain("text-white");
  });

  it("pins a 5-item bottom tab bar on phones with the safe-area inset", () => {
    expect(layout).toContain('data-testid="bottom-tab-bar"');
    expect(layout).toMatch(/data-testid="bottom-tab-bar"[\s\S]*?sm:hidden/);
    expect(layout).toContain("fixed inset-x-0 bottom-0");
    expect(layout).toContain("safe-area-inset-bottom");
  });

  it("keeps content clear of the tab bar", () => {
    expect(layout).toMatch(/<main[^>]*pb-\[calc\([^)]*safe-area-inset-bottom/);
  });

  it("keeps the key menu with language and sign out, and the locale switcher in the header from tablets up", () => {
    expect(layout).toContain("<KeyMenu");
    expect(layout).toMatch(/hidden md:block[\s\S]{0,80}<LocaleSwitcher/);
    expect(keyMenu).toContain("clearKey");
    expect(keyMenu).toContain('$t("Sign out")');
    expect(keyMenu).toContain('role="radiogroup"');
    expect(keyMenu).toContain("md:hidden");
  });

  it("sizes the shell with dvh", () => {
    expect(layout).toContain("min-h-dvh");
    expect(layout).not.toContain("h-screen");
  });
});
