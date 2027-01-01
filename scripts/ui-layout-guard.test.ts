import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Layout guard for the v2 redesign ("flat, calm, no tofu blocks").
//
// The old admin/portal pages were a mosaic of bordered `.card` boxes in left/right splits.
// The v2 primitives in @helm/ui (Page, Section, Panel, StatStrip, FactGrid, ...) make that
// impossible to write. This scan is a HARD ZERO: every hit in admin, portal or the shared
// ui package fails the test and names the rule, the file and the line. There is no
// baseline and no ratchet; fix the hit with a primitive or a design token.
//
// Run from the repo root, like scripts/i18n-workflow.test.ts:
//   CI=true pnpm exec vitest run scripts/ui-layout-guard.test.ts

const root = process.cwd();

type RuleId = "G2" | "G3" | "G4" | "G5" | "G6" | "G7" | "G8" | "G9" | "G13" | "G14";

interface Hit {
  index: number;
  text: string;
}

interface Rule {
  id: RuleId;
  name: string;
  /** Every violation in one file's source, with its offset. */
  find: (source: string, file: string) => Hit[];
  /** Number of violations in one file's source. */
  count: (source: string, file: string) => number;
  /** Which files the rule scans. Defaults to every scanned `.svelte` file. */
  applies?: (file: string) => boolean;
}

interface RuleDef extends Omit<Rule, "count"> {}

const matches = (source: string, pattern: RegExp): Hit[] =>
  [...source.matchAll(pattern)].map((m) => ({ index: m.index ?? 0, text: m[0] }));

/** An arbitrary grid template with a flexible and a fixed track: a left/right "rail". */
function railGridHits(source: string): Hit[] {
  return matches(source, /grid-cols-\[[^\]]*\]/g).filter(({ text }) => {
    if (/auto-fill|auto-fit/.test(text)) return false; // uniform tiles are fine
    return /\d(?:\.\d+)?fr(?![a-z])/.test(text) && /\d(?:rem|px)(?![a-z])/.test(text);
  });
}
const railGridCount = (source: string): number => railGridHits(source).length;

// FactGrid and StatStrip ARE the primitives behind rule G6: their own <dt>/<dd> markup is
// the one place a definition list is allowed.
const OWNS_DEFINITION_LISTS = /^packages\/ui\/src\/(?:FactGrid|StatStrip)\.svelte$/;

// `--color-ink*` are TEXT colours. A border, ring or outline in an ink colour is how a
// "selected / first / served" row used to look different from its neighbours; the one
// treatment now is a soft surface (`bg-neutral-soft`, documented at the top of the routing
// stage section in helm.css)
// with a filled marker and a word. There is no allowlist: a text underline would use
// `underline`/`decoration-*` on a non-ink colour.
const INK_EDGE = /(?<![\w-])(?:border|ring|outline|divide|decoration)(?:-[trblxyse])?-ink(?:-[a-z]+)*(?![\w-])/g;

const RULE_DEFS: RuleDef[] = [
  {
    id: "G2",
    name: "no `.card` boxes (use Panel, or stay flat)",
    find: (s) => matches(s, /class="[^"]*(?<![-\w])card(?![-\w])/g),
  },
  {
    id: "G3",
    name: "no col-span / row-span (sections never share a row)",
    find: (s) => matches(s, /(?<![-\w])(?:col|row)-span-/g),
  },
  {
    id: "G4",
    name: "no fixed+flexible rail grids (no left/right splits)",
    find: (s) => railGridHits(s),
  },
  {
    id: "G5",
    name: "no raw <details>/<summary> (use Disclosure)",
    find: (s) => matches(s, /<(?:details|summary)\b/g),
  },
  {
    id: "G6",
    name: "no hand-built <dt>/<dd> (use FactGrid)",
    find: (s) => matches(s, /<(?:dt|dd)\b/g),
    applies: (file) => !OWNS_DEFINITION_LISTS.test(file),
  },
  {
    id: "G7",
    name: "no `kpi` tiles (use StatStrip)",
    find: (s) => matches(s, /class="[^"]*(?<![-\w])kpi(?![-\w])/g),
  },
  {
    id: "G8",
    name: "no raw text sizes (use text-caption/body/heading/section/display)",
    find: (s) => matches(s, /(?<![-\w])text-(?:xs|sm|base|lg|xl|2xl|3xl)(?![-\w])/g),
  },
  {
    id: "G9",
    name: "no raw slate palette (use the ink/border/surface tokens)",
    find: (s) => matches(s, /(?<![-\w])(?:bg|text|border)-slate-\d+/g),
  },
  {
    id: "G13",
    name: "no viewport grid breakpoints in routes (use container queries)",
    find: (s) => matches(s, /(?<![-\w@])(?:sm|md|lg|xl|2xl):grid-cols/g),
    applies: (file) => /^apps\/(?:admin|portal)\/src\/routes\//.test(file),
  },
  {
    id: "G14",
    name: "no ink colour as a border, ring or outline (ink is text; mark selected with bg-neutral-soft)",
    find: (s) => matches(s, INK_EDGE),
  },
];

const RULES: Rule[] = RULE_DEFS.map((def) => ({
  ...def,
  count: (source, file) => def.find(source, file).length,
}));

interface Violation {
  rule: RuleId;
  file: string;
  line: number;
  text: string;
}

/** Every guard hit in one file, in source order, each with its 1-based line. */
function findViolations(source: string, file: string): Violation[] {
  const out: Violation[] = [];
  for (const rule of RULES) {
    if (rule.applies && !rule.applies(file)) continue;
    for (const { index, text } of rule.find(source, file)) {
      const line = source.slice(0, index).split("\n").length;
      out.push({ rule: rule.id, file, line, text: text.replace(/^class="[^"]*?(\S+)$/, "$1") });
    }
  }
  return out.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule, "en", { numeric: true }));
}

const SCAN_ROOTS = ["apps/admin/src", "apps/portal/src", "packages/ui/src"];

function walk(dir: string): string[] {
  if (!existsSync(join(root, dir))) return [];
  return readdirSync(join(root, dir)).flatMap((name) => {
    // `test/` holds svelte harnesses for the unit tests, not product UI.
    if (name === "node_modules" || name === ".svelte-kit" || name === "test") return [];
    const path = join(dir, name);
    if (statSync(join(root, path)).isDirectory()) return walk(path);
    // Component markup, plus the helper modules that return class strings.
    const source = /\.svelte$/.test(name) || (/\.ts$/.test(name) && !/\.(?:test|d)\.ts$/.test(name));
    return source ? [path.split("\\").join("/")] : [];
  });
}

function scannedFiles(): string[] {
  return SCAN_ROOTS.flatMap(walk).sort();
}

describe("ui layout guard: pattern counters", () => {
  it("counts only a `.card`, not card-title or card-actions", () => {
    const g2 = RULES.find((r) => r.id === "G2")!;
    expect(g2.count('<div class="card p-4"><div class="card-title">', "x")).toBe(1);
    expect(g2.count('<div class="flex card">', "x")).toBe(1);
    expect(g2.count('<div class="card-actions">', "x")).toBe(0);
    expect(g2.count('<div class="discard">', "x")).toBe(0);
  });

  it("counts col-span and row-span including variant prefixes", () => {
    const g3 = RULES.find((r) => r.id === "G3")!;
    expect(g3.count('class="col-span-8 @3xl:col-span-1 row-span-2"', "x")).toBe(3);
    expect(g3.count('class="grid-cols-3"', "x")).toBe(0);
  });

  it("flags a rail (fr + rem/px track) but not uniform auto-fill tiles", () => {
    expect(railGridCount('class="grid-cols-[minmax(0,1fr)_20rem]"')).toBe(1);
    expect(railGridCount('class="grid-cols-[26rem_1fr]"')).toBe(1);
    expect(railGridCount('class="grid-cols-[5fr_7fr]"')).toBe(0);
    expect(railGridCount('class="grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]"')).toBe(0);
    expect(railGridCount('class="grid-cols-3"')).toBe(0);
  });

  it("counts raw details, summary, dt and dd tags but not words that start with them", () => {
    const g5 = RULES.find((r) => r.id === "G5")!;
    const g6 = RULES.find((r) => r.id === "G6")!;
    expect(g5.count("<details><summary>x</summary></details>", "x")).toBe(2);
    expect(g5.count("<detailsView />", "x")).toBe(0);
    expect(g6.count("<dl><dt>a</dt><dd>b</dd></dl>", "x")).toBe(2);
    expect(g6.count("<ddHelper />", "x")).toBe(0);
  });

  it("counts a kpi tile but not kpi-value or kpi-label", () => {
    const g7 = RULES.find((r) => r.id === "G7")!;
    expect(g7.count('class="card kpi col-span-2"', "x")).toBe(1);
    expect(g7.count('class="kpi-value"', "x")).toBe(0);
  });

  it("counts raw text sizes, including after a variant, but not the type tokens", () => {
    const g8 = RULES.find((r) => r.id === "G8")!;
    expect(g8.count('class="text-sm fine:text-xs text-base"', "x")).toBe(3);
    expect(g8.count('class="text-body text-caption text-heading text-section"', "x")).toBe(0);
    expect(g8.count('class="text-display"', "x")).toBe(0);
  });

  it("counts raw slate shades but not the ink/border tokens", () => {
    const g9 = RULES.find((r) => r.id === "G9")!;
    expect(g9.count('class="bg-slate-50 text-slate-500 border-slate-200"', "x")).toBe(3);
    expect(g9.count('class="text-ink-muted border-border bg-canvas"', "x")).toBe(0);
  });

  it("counts an ink border, ring or outline (with variants) but not ink text or other borders", () => {
    const g14 = RULES.find((r) => r.id === "G14")!;
    expect(
      g14.count('class="border-ink first:border-ink-strong aria-pressed:ring-ink focus-visible:outline-ink"', "x"),
    ).toBe(4);
    expect(g14.count('class="border-t-ink divide-ink ring-1 ring-ink-faint"', "x")).toBe(3);
    expect(g14.count('class="text-ink bg-ink border-border-frame"', "x")).toBe(0);
    expect(g14.count('class="text-ink-strong ring-slate-400 border-border-control my-border-ink"', "x")).toBe(0);
  });

  it("counts viewport grid breakpoints, only inside routes", () => {
    const g13 = RULES.find((r) => r.id === "G13")!;
    expect(g13.count('class="md:grid-cols-2 xl:grid-cols-[1fr_2fr] @3xl:grid-cols-2"', "x")).toBe(2);
    // Container queries are the approved tool: only a viewport prefix counts.
    expect(g13.count('class="@xl:grid-cols-2 @2xl:grid-cols-3 @sm:grid-cols-1"', "x")).toBe(0);
    expect(g13.count('class="grid @xl:grid-cols-2 lg:grid-cols-3"', "x")).toBe(1);
    expect(g13.applies?.("apps/admin/src/routes/keys/+page.svelte")).toBe(true);
    expect(g13.applies?.("apps/admin/src/lib/components/Foo.svelte")).toBe(false);
  });
});

describe("ui layout guard: hard zero", () => {
  it("fails on a single new `text-sm`, naming the rule, the file and the line", () => {
    const hits = findViolations(
      '<div class="flex">\n  <p class="text-sm text-ink">x</p>\n</div>\n',
      "apps/admin/src/routes/a/+page.svelte",
    );
    expect(hits).toEqual([
      { rule: "G8", file: "apps/admin/src/routes/a/+page.svelte", line: 2, text: "text-sm" },
    ]);
  });

  it("reports every rule hit on its own line", () => {
    const hits = findViolations(
      '<dl>\n<dt class="text-slate-500">a</dt>\n</dl>\n<div class="card">',
      "apps/portal/src/lib/B.svelte",
    );
    expect(hits.map((h) => `${h.rule}:${h.line}`)).toEqual(["G6:2", "G9:2", "G2:4"]);
  });

  it("has no baseline and no update switch any more", () => {
    expect(existsSync(join(root, "scripts/ui-layout-baseline.json"))).toBe(false);
  });

  it("finds zero violations across admin, portal and packages/ui", () => {
    const hits = scannedFiles().flatMap((file) =>
      findViolations(readFileSync(join(root, file), "utf8"), file),
    );
    expect(
      hits.map((h) => `${h.rule} ${h.file}:${h.line}  ${h.text}`),
      "Use the @helm/ui primitives and design tokens instead.",
    ).toEqual([]);
  });

  it("keeps admin controls, focus states and feedback on the shared palette and radii", () => {
    // Include class: directives, focus/hover variants and admin-only recipes.
    // The UI package defines the underlying colours. Its surface-300 and other
    // numbered semantic roles remain available to consumers.
    const raw = /\b(?:(?:text|bg|border|divide|ring|outline|fill|stroke|accent)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}|rounded-md|text-\[\d+(?:\.\d+)?(?:px|rem)\]|text-(?:xs|sm|base|lg|xl|2xl|3xl))(?![\w-])/g;
    const hits = [...walk("apps/admin/src"), "apps/admin/src/app.css"].flatMap((file) => {
      const source = readFileSync(join(root, file), "utf8");
      return matches(source, raw).map(({ index, text }) =>
        file + ":" + source.slice(0, index).split("\n").length + "  " + text,
      );
    });
    expect(hits).toEqual([]);
  });

  it("keeps ink colours out of every border, ring and outline in helm.css", () => {
    const css = readFileSync(join(root, "packages/ui/src/styles/helm.css"), "utf8");
    const hits = [
      ...matches(css, INK_EDGE),
      // `border-color: var(--color-ink)`, `border: 1px solid var(--color-ink-faint)`, outline, shadow rings.
      ...matches(css, /(?:border|outline)[\w-]*\s*:[^;{}]*var\(--color-ink/g),
      ...matches(css, /box-shadow\s*:[^;{}]*var\(--color-ink/g),
    ].map(({ index, text }) => `helm.css:${css.slice(0, index).split("\n").length}  ${text}`);
    expect(hits, "Mark a selected item with bg-neutral-soft (see helm.css), never an ink border.").toEqual([]);
  });

  it("hides the browser's own clear control on every search input (the blue ×)", () => {
    const css = readFileSync(join(root, "packages/ui/src/styles/helm.css"), "utf8");
    const rule = /input\[type=['"]search['"]\]::-webkit-search-cancel-button\s*\{([^}]*)\}/.exec(css);
    expect(rule, "helm.css must hide ::-webkit-search-cancel-button for input[type='search']").not.toBeNull();
    expect(rule?.[1]).toMatch(/display:\s*none|appearance:\s*none/);
  });

  it("scans admin, portal and the shared ui package, never a test file", () => {
    const files = scannedFiles();
    expect(files.some((f) => f.startsWith("apps/admin/src/"))).toBe(true);
    expect(files.some((f) => f.startsWith("apps/portal/src/"))).toBe(true);
    expect(files.some((f) => f.startsWith("packages/ui/src/"))).toBe(true);
    expect(files.every((f) => !f.includes(".test."))).toBe(true);
  });
});

describe("ui layout guard: primitive contract", () => {
  const PRIMITIVES = [
    "Page",
    "Section",
    "Card",
    "CardGrid",
    "Panel",
    "StatStrip",
    "FactGrid",
    "TileGrid",
    "DataTable",
    "Toolbar",
    "Disclosure",
    "Tabs",
    "SectionNav",
    "Callout",
    "EmptyState",
  ];
  const kebab = (name: string): string => name.replace(/(?<!^)([A-Z])/g, "-$1").toLowerCase();
  const read = (name: string): string =>
    readFileSync(join(root, `packages/ui/src/${name}.svelte`), "utf8");

  it.each(PRIMITIVES)("%s emits data-ui and forwards testid", (name) => {
    const source = read(name);
    expect(source).toContain(`data-ui="${kebab(name)}"`);
    expect(source).toMatch(/data-testid=\{testid\}/);
  });

  it.each(PRIMITIVES)("%s has no free `class` prop (layout is not restylable)", (name) => {
    const props = /\}\s*:\s*\{[\s\S]*?\}\s*=\s*\$props\(\)/.exec(read(name))?.[0] ?? "";
    expect(props).not.toMatch(/\bclass\??\s*:/);
  });

  it("exports every primitive from the package index", () => {
    const index = readFileSync(join(root, "packages/ui/src/index.ts"), "utf8");
    for (const name of PRIMITIVES) {
      expect(index, name).toContain(`default as ${name} }`);
    }
  });

  it("keeps the layout recipes free of a width cap", () => {
    const css = readFileSync(join(root, "packages/ui/src/styles/helm.css"), "utf8");
    const body = /\.ui-page-body\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(body).not.toMatch(/max-w-|max-width|mx-auto/);
    const page = /\.ui-page\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(page).not.toMatch(/max-w-|max-width|mx-auto/);
  });
});
