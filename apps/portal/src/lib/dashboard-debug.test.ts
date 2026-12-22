import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const page = readFileSync(
  new URL("../routes/+page.svelte", import.meta.url),
  "utf8",
);

it("shows all seven numbers in ONE strip (errors ride on the success rate) and separate model token counts", () => {
  // One flat StatStrip (seven stats at most): no boxed KPI cards, no grid of tiles.
  expect(page).toContain("<StatStrip");
  expect(page).not.toMatch(/class="[^"]*\bkpi\b/);
  // A hand-made `card` box class (not the `--space-card` padding token, nor `*-card` test ids).
  expect(page).not.toMatch(/class="[^"]*(?<![-\w])card(?![-\w)])/);
  for (const key of [
    "requests",
    "success",
    "tokens",
    "spend",
    "latency",
    "speed",
    "cache",
  ]) {
    expect(page).toContain(`key: "${key}"`);
  }
  for (const field of [
    "error_count",
    "ok_count",
    "avg_latency_ms",
    "avg_tps",
    "cache_hit_rate",
    "cached_tokens",
  ]) {
    expect(page).toContain(`totals.${field}`);
  }
  for (const label of ["Input tokens", "Output tokens"]) {
    expect(page).toMatch(
      new RegExp(
        `<td\\s+data-label=\\{\\$t\\("${label}"\\)\\}\\s+class="table-mode:text-right tabular-nums"`,
      ),
    );
  }
  expect(page).toContain("formatTokens(row.input)");
  expect(page).toContain("formatTokens(row.output)");
});

it("shows tokens by model as a donut beside ranked bars, and the budget as its own card", () => {
  expect(page).toContain("<ModelShare");
  expect(page).toContain("<ModelDonut");
  // The trend and the model share are cards of one grid row on a wide page (8 + 4), stacked below it.
  expect(page).toMatch(/<CardGrid[\s\S]*testid="trend-card"[\s\S]*testid="model-share-card"/);
  expect(page).not.toContain("ModelShareCard");
  expect(page).toContain('testid="budget-card"');
  expect(page).toContain("budgetLine(");
});
