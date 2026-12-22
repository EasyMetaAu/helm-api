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

it("shows the memory numbers as the shared MemoryStats strip, in full numbers with units", () => {
  expect(page).toContain("<MemoryStats");
  expect(page).toContain('testid="memory-stats"');
  // Not boxed cards, and no compact 10.4K on a memory page.
  expect(page).not.toContain('class="card');
  expect(page).not.toContain("formatCount");
  expect(page).not.toContain("<StatStrip");
  // A gateway without memory hides the strip silently (503 memory_unavailable).
  expect(page).toMatch(
    /status === 503 &&\s+\w+\.code === "memory_unavailable"/,
  );
});
