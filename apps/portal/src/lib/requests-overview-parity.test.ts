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
  it.each(["TokenTrendChart.svelte", "ModelDonut.svelte", "RangeBar.svelte"])(
    "%s is the same component in both apps",
    (file) => {
      expect(portal(file)).toBe(admin(file));
    },
  );
});

describe("portal request rows follow the admin row design", () => {
  const TEST_IDS = [
    "requests-table",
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
  ];

  it("exposes the same test ids, on the portal's v3 row recipe", () => {
    const a = admin("RequestsTable.svelte");
    const p = portal("RequestsTable.svelte");
    for (const id of TEST_IDS) {
      expect(a, `admin ${id}`).toContain(`data-testid="${id}"`);
      expect(p, `portal ${id}`).toContain(`data-testid="${id}"`);
    }
    // The portal row is the shared magpie recipe from helm.css: time, route, chips, numbers, chevron.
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
      expect(p, `portal ${cls}`).toContain(cls);
    }
  });

  it("keeps the fallback badge, the error line and the session label in the row", () => {
    const p = portal("RequestsTable.svelte");
    expect(p).toContain('class="badge-fallback');
    expect(p).toContain("sessionLabel");
    expect(p).toContain("row.error_reason");
  });

  it("shows who called (client icon and name) before where it went, with no client when unknown", () => {
    const p = portal("RequestsTable.svelte");
    expect(p).toContain('data-testid="cell-client"');
    expect(p).toContain("clientKindIcon(");
    expect(p).toContain("clientKindLabel(");
  });

  it("uses the same short id and cost format as the admin row", () => {
    for (const source of [admin("RequestsTable.svelte"), portal("RequestsTable.svelte")]) {
      expect(source).toContain("shortRequestId(");
      expect(source).toContain("formatUsdFixed(");
    }
  });

  it("has no list|detail preview pane any more", () => {
    expect(existsSync(new URL("./components/RequestPreview.svelte", import.meta.url))).toBe(
      false,
    );
  });
});
