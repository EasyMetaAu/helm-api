import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The cadence menu of the refresh control is drawn by the shared top-layer Popover (moved
// to <body>, flips and shifts near the screen edge), exactly like the admin copy, so a
// toolbar or a scroll area can never clip it. The portal has no component renderer, so this
// pins the markup contract; the admin copy has the DOM tests.
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");
// One component in @helm/ui serves both apps; neither app keeps a copy.
const shared = read("../../../../packages/ui/src/usage/RefreshControl.svelte");

describe("portal refresh control menu", () => {
  it("draws the menu with the shared Popover, not an absolute box", () => {
    const source = shared;
    expect(source).toMatch(/import Popover from ["']\.\.\/Popover\.svelte["']/);
    expect(source).toContain("<Popover");
    expect(source).not.toMatch(/absolute right-0 top-full/);
    expect(source).not.toContain("onWindowPointerDown");
  });

  it("keeps every test id and the menu roles", () => {
    const source = shared;
    for (const id of [
      "refresh-control",
      "refresh-now",
      "refresh-toggle",
      "refresh-menu",
      "refresh-interval-off",
      "refresh-interval-{opt.seconds}",
      "refresh-active",
    ]) {
      expect(source).toContain(`data-testid="${id}"`);
    }
    expect(source).toContain('role="menu"');
    expect(source).toContain('role="menuitemradio"');
    expect(source).toContain('aria-haspopup="menu"');
  });
});
