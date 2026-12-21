import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const page = readFileSync(
  new URL("../routes/+page.svelte", import.meta.url),
  "utf8",
);

it("shows all eight KPI cards in one container-query grid and separate model token counts", () => {
  // One grid for all eight cards: 2 columns on a phone, 4 from 48rem, 8 from 96rem,
  // each card using the shared .kpi recipe (the 8 cards stay; only the grid changed).
  expect(page).toContain("grid-cols-2");
  expect(page).toContain("@3xl:grid-cols-4");
  expect(page).toContain("@min-[96rem]:grid-cols-8");
  expect(page.match(/class="card kpi"/g)?.length).toBe(8);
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
