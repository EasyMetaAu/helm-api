import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Small-screen guards for the key-holder portal: tables switch layout on their
// own frame width, controls share one touch height, and every ink class used in
// markup is a real @theme token (an undefined `text-ink-2` generates nothing, so
// inactive nav items rendered the same as active ones).
const srcDir = join(dirname(fileURLToPath(import.meta.url)), "..");
// Tokens, variants and recipes live in the shared @helm/ui stylesheet.
const css = readFileSync(
  join(srcDir, "../../../packages/ui/src/styles/helm.css"),
  "utf8",
);

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path, ext);
    return ext.test(name) ? [path] : [];
  });
}

const svelte = files(srcDir, /\.svelte$/);

function recipe(name: string): string {
  return new RegExp(`\\.${name}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
}

describe("cards table", () => {
  it("switches layout with a container query on its frame", () => {
    const start = css.indexOf(".cards-table {");
    const body = css.slice(start, css.indexOf("/* — Tabs", start));
    expect(body).not.toMatch(/\blg:/);
    expect(body).toMatch(/\btable-mode:/);
    expect(body).toMatch(/\.cards-table-frame\s*\{[^}]*container/);
    expect(css).toMatch(
      /@custom-variant table-mode[\s\S]*?@container cards-table/,
    );
  });

  it("renders request rows as two-line cards on phones through the shared row recipe", () => {
    expect(css).toMatch(/\.req-list\s*\{[^}]*container/);
    expect(css).toMatch(/@container req-list/);
    const table = readFileSync(
      join(srcDir, "lib/components/RequestsTable.svelte"),
      "utf8",
    );
    expect(table).toContain('class="req-list"');
    expect(table).toContain('class="req-grid"');
    expect(css).toMatch(/@container req-list \(width >= 70rem\)/);
    expect(css).toMatch(/grid-template-columns:\s*subgrid/);
    expect(table).toContain("req-cell-model");
    for (const page of [
      "routes/+page.svelte",
      "routes/requests/+page.svelte",
    ]) {
      const source = readFileSync(join(srcDir, page), "utf8");
      expect(source, page).toContain("<RequestsTable");
    }
  });

  it("keeps per-cell table styling on the same container switch", () => {
    const offenders = svelte.flatMap((file) => {
      const source = readFileSync(file, "utf8");
      const tables =
        source.match(/<table class="cards-table[\s\S]*?<\/table>/g) ?? [];
      return tables.some((table) => /[\s"'{]lg:/.test(table))
        ? [file.slice(srcDir.length)]
        : [];
    });
    expect(offenders).toEqual([]);
  });

  it("uses cards-table (not the nowrap table-wrap) for the remaining data tables", () => {
    const source = readFileSync(join(srcDir, "routes", "+page.svelte"), "utf8");
    expect(source).not.toContain("table-wrap");
    expect(source).toContain("cards-table-frame");
    // Every cell labels itself for the stacked layout.
    const body = source.match(/<tbody>[\s\S]*?<\/tbody>/g) ?? [];
    for (const tbody of body) {
      expect(tbody.match(/<td(?![^>]*data-label)/g) ?? []).toEqual([]);
    }
    const list = readFileSync(
      join(srcDir, "routes", "requests/+page.svelte"),
      "utf8",
    );
    expect(list).not.toContain("<table");
  });
});

describe("touch targets", () => {
  // Touch sizing follows the input device, never the viewport width (an iPad in
  // landscape is still a finger): 44px unless the primary pointer is fine.
  it("gives form controls the same touch height as buttons, compact only on a fine pointer", () => {
    expect(css).toMatch(/@custom-variant fine \(@media \(pointer: fine\)\)/);
    for (const name of [
      "input",
      "input-sm",
      "select",
      "btn-primary",
      "btn-secondary",
    ]) {
      expect(recipe(name), name).toMatch(/\bmin-h-11\b[\s\S]*\bfine:min-h-0\b/);
    }
  });

  it("never shrinks a control by viewport width", () => {
    const offenders = svelte.filter((file) =>
      /\b(?:sm|md|lg|xl):(?:min-h-0|h-7 \w+:w-7)\b/.test(
        readFileSync(file, "utf8"),
      ),
    );
    expect(offenders.map((file) => file.slice(srcDir.length))).toEqual([]);
  });

  it("sizes the shell with dvh", () => {
    const layout = readFileSync(join(srcDir, "routes/+layout.svelte"), "utf8");
    expect(layout).toContain("min-h-dvh");
    expect(layout).not.toContain("min-h-screen");
  });

  it("never wraps button labels", () => {
    for (const name of ["btn-primary", "btn-secondary", "btn-danger"]) {
      expect(recipe(name), name).toMatch(/\bwhitespace-nowrap\b/);
    }
  });
});

describe("ink tokens", () => {
  it("only uses ink-* colors that @theme defines", () => {
    const defined = new Set(
      [...css.matchAll(/--color-(ink[\w-]*):/g)].map((m) => m[1]),
    );
    const used = svelte.flatMap((file) =>
      [
        ...readFileSync(file, "utf8").matchAll(
          /(?:text|bg|border|fill|stroke)-(ink[\w-]*)/g,
        ),
      ].map((m) => `${file.slice(srcDir.length)}: ${m[1]}`),
    );
    const undefinedUses = used.filter(
      (entry) => !defined.has(entry.split(": ")[1]),
    );
    expect(undefinedUses).toEqual([]);
  });
});

describe("header", () => {
  const layout = readFileSync(join(srcDir, "routes/+layout.svelte"), "utf8");
  const switcher = readFileSync(
    join(srcDir, "lib/components/LocaleSwitcher.svelte"),
    "utf8",
  );

  it("gives each locale switcher its own id", () => {
    expect(switcher).not.toContain('id="locale-switcher"');
    expect(switcher).toMatch(/\bid\b[^;]*=/);
    const ids = [...layout.matchAll(/<LocaleSwitcher[^>]*\bid="([^"]+)"/g)].map(
      (m) => m[1],
    );
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBe(layout.match(/<LocaleSwitcher/g)?.length);
  });

  it("has no hamburger: phones get the bottom tab bar, and no unicode glyph stands in for an icon", () => {
    expect(layout).not.toContain("☰");
    expect(layout).not.toContain('aria-label={$t("Menu")}');
    expect(layout).toContain('data-testid="bottom-tab-bar"');
  });

  it("does not repeat the header locale switcher inside the key menu from lg up", () => {
    const keyMenu = readFileSync(
      join(srcDir, "lib/components/KeyMenu.svelte"),
      "utf8",
    );
    expect(keyMenu).toMatch(/<div class="lg:hidden">\s*<p/);
    expect(layout).toMatch(/<div class="hidden lg:block">\s*<LocaleSwitcher/);
  });
});
