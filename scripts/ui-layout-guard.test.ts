import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Layout guard for the v2 redesign ("flat, calm, no tofu blocks").
//
// The old admin/portal pages are a mosaic of bordered `.card` boxes in left/right splits.
// The v2 primitives in @helm/ui (Page, Section, Panel, StatStrip, FactGrid, ...) make that
// impossible to write, but the old pages still exist. This scan counts every mosaic
// pattern per file and RATCHETS: a count may only go down.
//
//  - A file may not exceed its baseline in scripts/ui-layout-baseline.json (a file that is
//    not listed has a baseline of 0, so new files start clean).
//  - A file BELOW its baseline fails too, with the reminder to lower the baseline, so a
//    migration locks its gain in. Run once with UPDATE_UI_LAYOUT_BASELINE=1 to rewrite the
//    file from the current counts (it refuses to raise any count).
//  - The migration is done when every baseline is {}.
//
// Run from the repo root, like scripts/i18n-workflow.test.ts:
//   CI=true pnpm exec vitest run scripts/ui-layout-guard.test.ts

const root = process.cwd();
const BASELINE_PATH = "scripts/ui-layout-baseline.json";

type RuleId = "G2" | "G3" | "G4" | "G5" | "G6" | "G7" | "G8" | "G9" | "G13";

interface Rule {
  id: RuleId;
  name: string;
  /** Number of violations in one file's source. */
  count: (source: string, file: string) => number;
  /** Which files the rule scans. Defaults to every admin and portal `.svelte`. */
  applies?: (file: string) => boolean;
}

const matches = (source: string, pattern: RegExp): number =>
  [...source.matchAll(pattern)].length;

/** An arbitrary grid template with a flexible and a fixed track: a left/right "rail". */
function railGridCount(source: string): number {
  return [...source.matchAll(/grid-cols-\[[^\]]*\]/g)].filter(([token]) => {
    if (/auto-fill|auto-fit/.test(token)) return false; // uniform tiles are fine
    return /\d(?:\.\d+)?fr(?![a-z])/.test(token) && /\d(?:rem|px)(?![a-z])/.test(token);
  }).length;
}

const RULES: Rule[] = [
  {
    id: "G2",
    name: "no `.card` boxes (use Panel, or stay flat)",
    count: (s) => matches(s, /class="[^"]*(?<![-\w])card(?![-\w])/g),
  },
  {
    id: "G3",
    name: "no col-span / row-span (sections never share a row)",
    count: (s) => matches(s, /(?<![-\w])(?:col|row)-span-/g),
  },
  {
    id: "G4",
    name: "no fixed+flexible rail grids (no left/right splits)",
    count: (s) => railGridCount(s),
  },
  {
    id: "G5",
    name: "no raw <details>/<summary> (use Disclosure)",
    count: (s) => matches(s, /<(?:details|summary)\b/g),
  },
  {
    id: "G6",
    name: "no hand-built <dt>/<dd> (use FactGrid)",
    count: (s) => matches(s, /<(?:dt|dd)\b/g),
  },
  {
    id: "G7",
    name: "no `kpi` tiles (use StatStrip)",
    count: (s) => matches(s, /class="[^"]*(?<![-\w])kpi(?![-\w])/g),
  },
  {
    id: "G8",
    name: "no raw text sizes (use text-caption/body/heading/section/display)",
    count: (s) => matches(s, /(?<![-\w])text-(?:xs|sm|base|lg|xl|2xl|3xl)(?![-\w])/g),
  },
  {
    id: "G9",
    name: "no raw slate palette (use the ink/border/surface tokens)",
    count: (s) => matches(s, /(?<![-\w])(?:bg|text|border)-slate-\d+/g),
  },
  {
    id: "G13",
    name: "no viewport grid breakpoints in routes (use container queries)",
    count: (s) => matches(s, /(?<![-\w@])(?:sm|md|lg|xl|2xl):grid-cols/g),
    applies: (file) => /^apps\/(?:admin|portal)\/src\/routes\//.test(file),
  },
];

const SCAN_ROOTS = ["apps/admin/src", "apps/portal/src"];

function walk(dir: string): string[] {
  if (!existsSync(join(root, dir))) return [];
  return readdirSync(join(root, dir)).flatMap((name) => {
    if (name === "node_modules" || name === ".svelte-kit") return [];
    const path = join(dir, name);
    if (statSync(join(root, path)).isDirectory()) return walk(path);
    return /\.svelte$/.test(name) ? [path.split("\\").join("/")] : [];
  });
}

function scannedFiles(): string[] {
  return SCAN_ROOTS.flatMap(walk).sort();
}

type Counts = Record<string, Record<string, number>>;

function currentCounts(files: string[]): Counts {
  const out: Counts = {};
  for (const rule of RULES) out[rule.id] = {};
  for (const file of files) {
    const source = readFileSync(join(root, file), "utf8");
    for (const rule of RULES) {
      if (rule.applies && !rule.applies(file)) continue;
      const n = rule.count(source, file);
      if (n > 0) (out[rule.id] as Record<string, number>)[file] = n;
    }
  }
  return out;
}

function readBaseline(): Counts {
  if (!existsSync(join(root, BASELINE_PATH))) return {};
  return JSON.parse(readFileSync(join(root, BASELINE_PATH), "utf8")) as Counts;
}

function sorted(counts: Counts): Counts {
  const out: Counts = {};
  for (const rule of RULES) {
    const files = counts[rule.id] ?? {};
    out[rule.id] = Object.fromEntries(
      Object.keys(files)
        .sort()
        .map((file) => [file, files[file] as number]),
    );
  }
  return out;
}

const total = (files: Record<string, number> | undefined): number =>
  Object.values(files ?? {}).reduce((sum, n) => sum + n, 0);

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

describe("ui layout guard: ratchet", () => {
  const files = scannedFiles();
  const current = sorted(currentCounts(files));
  const baseline = readBaseline();

  if (process.env.UPDATE_UI_LAYOUT_BASELINE === "1") {
    it("rewrites the baseline from the current counts (never raising one)", () => {
      const raised: string[] = [];
      // An empty baseline ({}) is the bootstrap: the first run records today's counts.
      const bootstrap = Object.values(baseline).every((rule) => Object.keys(rule).length === 0);
      for (const rule of RULES) {
        for (const [file, n] of Object.entries(current[rule.id] ?? {})) {
          const before = baseline[rule.id]?.[file] ?? 0;
          if (!bootstrap && n > before) {
            raised.push(`${rule.id} ${file}: ${before} -> ${n}`);
          }
        }
      }
      expect(raised, "a baseline may only go down").toEqual([]);
      writeFileSync(join(root, BASELINE_PATH), `${JSON.stringify(current, null, 2)}\n`);
    });
    return;
  }

  it("has a baseline file", () => {
    expect(existsSync(join(root, BASELINE_PATH))).toBe(true);
  });

  it.each(RULES.map((rule) => [rule.id, rule] as const))(
    "%s never rises above its baseline, and the baseline never lags behind",
    (id, rule) => {
      const now = current[id] ?? {};
      const was = baseline[id] ?? {};
      const raised: string[] = [];
      const stale: string[] = [];
      for (const file of new Set([...Object.keys(now), ...Object.keys(was)])) {
        const n = now[file] ?? 0;
        const b = was[file] ?? 0;
        if (n > b) raised.push(`${file}: ${n} > baseline ${b}`);
        if (n < b) stale.push(`${file}: ${n} < baseline ${b}`);
      }
      expect(
        raised,
        `${id} ${rule.name}: new violations. Use the @helm/ui primitives instead.`,
      ).toEqual([]);
      expect(
        stale,
        `${id}: improved. Lower scripts/ui-layout-baseline.json ` +
          `(UPDATE_UI_LAYOUT_BASELINE=1 CI=true pnpm exec vitest run scripts/ui-layout-guard.test.ts).`,
      ).toEqual([]);
    },
  );

  it("reports the per-rule totals (the migration burn-down)", () => {
    const totals = Object.fromEntries(RULES.map((rule) => [rule.id, total(current[rule.id])]));
    // Informational: the baseline must agree with what the scan found today.
    expect(totals).toEqual(
      Object.fromEntries(RULES.map((rule) => [rule.id, total(baseline[rule.id])])),
    );
  });

  it("scans both apps", () => {
    expect(files.some((f) => f.startsWith("apps/admin/src/"))).toBe(true);
    expect(files.some((f) => f.startsWith("apps/portal/src/"))).toBe(true);
    expect(files.every((f) => !f.includes(".test."))).toBe(true);
  });
});

describe("ui layout guard: primitive contract", () => {
  const PRIMITIVES = [
    "Page",
    "Section",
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
