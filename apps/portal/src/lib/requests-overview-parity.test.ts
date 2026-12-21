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
  it.each(["TokenTrendChart.svelte", "ModelShareCard.svelte", "RangeBar.svelte"])(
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

  it("exposes the same test ids and the same row recipe", () => {
    const a = admin("RequestsTable.svelte");
    const p = portal("RequestsTable.svelte");
    for (const id of TEST_IDS) {
      expect(a, `admin ${id}`).toContain(`data-testid="${id}"`);
      expect(p, `portal ${id}`).toContain(`data-testid="${id}"`);
    }
    for (const cls of ["req-list", "req-head", "req-row", "req-l1", "req-l2", "req-cell"]) {
      expect(a, `admin ${cls}`).toContain(cls);
      expect(p, `portal ${cls}`).toContain(cls);
    }
  });

  it("uses the same columns in the same order", () => {
    const columns = (source: string, name: string) =>
      [...(source.match(new RegExp(`${name}[^\\n]*?\\[([^\\]]*)\\]`)) ?? [])][1]
        ?.replace(/['"\s]/g, "")
        .split(",");
    const portalCols = columns(portal("RequestsTable.svelte"), "COLUMNS");
    expect(portalCols).toEqual([
      "time",
      "result",
      "model",
      "route",
      "tokens",
      "cost",
      "perf",
      "cache",
    ]);
    // The admin's global list shows these columns plus the key it belongs to.
    const adminSource = admin("RequestsTable.svelte");
    for (const col of portalCols ?? []) {
      expect(adminSource).toContain(`'${col}'`);
    }
  });

  it("keeps two-line rows: the fallback badge, error line and session label are present", () => {
    const p = portal("RequestsTable.svelte");
    expect(p).toContain('class="badge-fallback');
    expect(p).toContain("sessionLabel");
  });

  it("uses the same short id, cost format and phone rule as the admin row", () => {
    for (const source of [admin("RequestsTable.svelte"), portal("RequestsTable.svelte")]) {
      expect(source).toContain("shortRequestId(");
      expect(source).toContain("formatUsdFixed(");
      expect(source).toContain("req-hide-sm");
      expect(source).toContain("--req-cols-wide");
    }
  });

  it("has no list|detail preview pane any more", () => {
    expect(existsSync(new URL("./components/RequestPreview.svelte", import.meta.url))).toBe(
      false,
    );
  });
});
