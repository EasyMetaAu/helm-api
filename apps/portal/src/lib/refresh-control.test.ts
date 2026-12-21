import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The cadence menu of the refresh control is drawn by the shared top-layer Popover (moved
// to <body>, flips and shifts near the screen edge), exactly like the admin copy, so a
// toolbar or a scroll area can never clip it. The portal has no component renderer, so this
// pins the markup contract; the admin copy has the DOM tests.
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8");
const portal = read("./components/RefreshControl.svelte");
const admin = read(
  "../../../admin/src/lib/components/RefreshControl.svelte",
);

describe("portal refresh control menu", () => {
  it.each([
    ["portal", portal],
    ["admin", admin],
  ])("%s draws the menu with the shared Popover, not an absolute box", (_name, source) => {
    expect(source).toMatch(/import \{ Popover \} from ["']@helm\/ui["']/);
    expect(source).toContain("<Popover");
    expect(source).not.toMatch(/absolute right-0 top-full/);
    expect(source).not.toContain("onWindowPointerDown");
  });

  it.each([
    ["portal", portal],
    ["admin", admin],
  ])("%s keeps every test id and the menu roles", (_name, source) => {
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
