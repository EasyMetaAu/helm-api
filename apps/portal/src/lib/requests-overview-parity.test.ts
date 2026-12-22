import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The portal mirrors the admin's request row and overview widgets (the portal's row shape
// differs, so the row cannot be one shared component). This pins what must stay identical.
const admin = (path: string) =>
  readFileSync(
    new URL(`../../../admin/src/lib/components/${path}`, import.meta.url),
    "utf8",
  );
const portal = (path: string) =>
  readFileSync(new URL(`./components/${path}`, import.meta.url), "utf8");

describe("portal and admin share the overview widgets", () => {
  it.each(["TokenTrendChart", "ModelDonut", "RangeBar"])(
    "%s is one @helm/ui component, with no copy in either app",
    (name) => {
      expect(
        existsSync(new URL(`../../../../packages/ui/src/usage/${name}.svelte`, import.meta.url)),
      ).toBe(true);
      expect(existsSync(new URL(`./components/${name}.svelte`, import.meta.url))).toBe(false);
      expect(
        existsSync(
          new URL(`../../../admin/src/lib/components/${name}.svelte`, import.meta.url),
        ),
      ).toBe(false);
    },
  );
});

describe("portal request rows are the admin rows", () => {
  const ui = readFileSync(
    new URL("../../../../packages/ui/src/request/RequestRows.svelte", import.meta.url),
    "utf8",
  );
  const wrapper = portal("PortalRequestRows.svelte");

  it("draw them with the one shared RequestRows component, not a portal copy", () => {
    expect(wrapper).toContain("RequestRows");
    expect(ui).toContain("testid = 'requests-table'");
    expect(existsSync(new URL("./components/RequestsTable.svelte", import.meta.url))).toBe(false);
    const adminWrapper = admin("RecentRequests.svelte");
    expect(adminWrapper).toContain("RequestRows");
  });

  it("expose the same test ids and row recipe", () => {
    for (const id of [
      "request-row",
      "request-detail-link",
      "cell-result",
      "result-dot",
      "cell-model",
      "cell-routing",
      "decided-by",
      "cell-cost",
      "cell-performance",
      "cell-tps",
      "cell-short-id",
      "cell-cache",
    ]) {
      expect(ui, id).toContain(`data-testid="${id}"`);
    }
    for (const cls of [
      "recent-list",
      "recent-row",
      "recent-when",
      "recent-route",
      "recent-lane",
      "recent-tokens",
      "recent-cost",
      "recent-duration",
      "recent-chevron",
    ]) {
      expect(ui, cls).toContain(cls);
    }
  });

  it("keep the fallback badge and the error line in the row", () => {
    expect(ui).toContain("exec +{n}");
    expect(ui).toContain("r.errorClass");
  });

  it("show who called only when a client is known, and never a key or account", () => {
    const mapper = readFileSync(new URL("./request-rows.ts", import.meta.url), "utf8");
    expect(ui).toContain("request-who");
    expect(mapper).toContain("keyId: null");
    expect(mapper).toContain("accountLabel: null");
    expect(wrapper).toContain("showSession={false}");
  });

  it("has no list|detail preview pane any more", () => {
    expect(existsSync(new URL("./components/RequestPreview.svelte", import.meta.url))).toBe(
      false,
    );
  });
});
