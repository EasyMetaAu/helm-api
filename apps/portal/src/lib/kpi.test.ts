import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const locale = (name: string) =>
  JSON.parse(read(`apps/portal/src/locales/${name}.json`)) as Record<string, string>;

describe("portal KPI cards", () => {
  it("shortens the comparison label so it stays on one line", () => {
    const key = "vs the same-length period before";
    expect(locale("en")[key]).toBe("vs previous period");
    expect(locale("zh-hans")[key]).toBe("较上一时段");
    expect(locale("zh-hant")[key]).toBe("較上一時段");
    for (const name of ["ja", "ko", "es", "pt"]) {
      expect(locale(name)[key].length).toBeLessThanOrEqual(20);
    }
  });

  it("keeps the number and its unit together, with the unit at the small size", () => {
    const page = read("apps/portal/src/routes/+page.svelte");
    expect(page).not.toContain('"{value} tok/s"');
    // The unit is its own field of the strip stat, which draws it as the small .stat-unit.
    expect(page).toContain('unit: avgTps === "—" ? undefined : $t("tok/s")');
    expect(read("packages/ui/src/StatStrip.svelte")).toContain('class="stat-unit"');
  });

  it("never wraps a KPI value or its unit", () => {
    const css = read("packages/ui/src/styles/helm.css");
    for (const rule of [".stat-value", ".stat-unit"]) {
      // The rule that starts a line, not a nested selector such as `[data-ui='hero'] .stat-value`.
      const body = css.slice(css.search(new RegExp(`^\\s*\\${rule} \\{`, "m"))).split("}")[0];
      expect(body, rule).toContain("whitespace-nowrap");
    }
  });
});
