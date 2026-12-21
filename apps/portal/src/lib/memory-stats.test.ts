import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { formatLatestTimestamp, formatTimestamp } from "./format";

const page = readFileSync(
  new URL("../routes/memory/+page.svelte", import.meta.url),
  "utf8",
);

it("shows the latest activity in local time and handles an empty activity history", () => {
  expect(
    formatLatestTimestamp([
      "2026-11-28T23:30:00+02:00",
      null,
      "2026-11-28T22:00:00Z",
      "2026-11-27T21:00:00Z",
    ]),
  ).toBe(formatTimestamp("2026-11-28T22:00:00Z"));
  expect(formatLatestTimestamp([null, null])).toBe("—");
});

it("shows the memory numbers as one flat stat strip and omits unsupported statistics", () => {
  expect(page).toContain('testid="memory-stats"');
  expect(page).toContain("<StatStrip");
  // Not boxed cards: the strip replaces the old row of KPI tiles.
  expect(page).not.toContain('class="card');
  expect(page).toContain("stats.storage.activeFacts");
  expect(page).toContain("stats.storage.activeReflections");
  expect(page).toContain("stats.storage.messages");
  expect(page).toContain("stats.queue.staleRunning");
  // A queue that is taking too long is the one exception that gets a warning tone.
  expect(page).toMatch(/tone:\s*stats\.queue\.staleRunning > 0 \? "warn"/);
  expect(page).toMatch(
    /status === 503 &&\s+\w+\.code === "memory_unavailable"/,
  );
});
