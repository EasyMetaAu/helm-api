import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The shell, the request rows and the dialog frame live once, in @helm/ui. A copy of one
// in an app is how the two apps drifted apart before; this fails the build if one comes back.
const MOVED = [
  "RequestsTable",
  "AppSidebar",
  "AdminSidebar",
  "BottomTabBar",
  "MoreSheet",
  "NavProgress",
  "NavIcon",
  "PageSkeleton",
  "Breadcrumbs",
];
const appComponent = (app: "portal" | "admin", name: string) =>
  new URL(`../../../${app}/src/lib/components/${name}.svelte`, import.meta.url);

describe("shared components are not copied into the apps", () => {
  it.each(["portal", "admin"] as const)(
    "%s has no local copy of a moved component",
    (app) => {
      const back = MOVED.filter((name) => existsSync(appComponent(app, name)));
      // The admin's own (dead) request table is the one old file kept; the portal never gets one.
      expect(
        back.filter((name) => !(app === "admin" && name === "RequestsTable")),
      ).toEqual([]);
    },
  );

  it.each(["portal", "admin"] as const)(
    "%s Modal is only an adapter that gives the shared dialog its translated label",
    (app) => {
      const source = readFileSync(appComponent(app, "Modal"), "utf8");
      expect(source).toContain('import { Modal } from "@helm/ui"');
      expect(source).not.toContain("modal-panel");
      expect(source).not.toContain("modal-backdrop");
    },
  );
});
