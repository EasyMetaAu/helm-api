import { expect, it } from "vitest";
import { createResponsesProgress } from "./responses-progress.js";

it("distinguishes signal-only frames and unknown labels from semantic progress", () => {
  const { stats, observe } = createResponsesProgress();
  const type = "response.function_call_arguments.delta";
  const chunk = { type, delta: "{", output_index: 0 };
  observe("", "", { ...chunk, sequence_number: 0 }, 1);
  observe("", "", { ...chunk, sequence_number: 1 }, 2);
  expect(stats.last_progress_elapsed_ms).toBe(1);
  observe("", "", { ...chunk, sequence_number: 2, output_index: 1 }, 3);
  observe("", "", { ...chunk, sequence_number: 3, delta: "\u3000\t" }, 4);
  observe("", "", { ...chunk, sequence_number: 2, delta: "stale" }, 5);
  observe("", "", { ...chunk, sequence_number: 3, delta: "duplicate" }, 6);
  observe("private-label", "not JSON", null, 7);
  observe("", "{}", { type: "__proto__", sequence_number: -1 }, 8);
  observe("", "{}", { type: "constructor", sequence_number: 1e30 }, 9);
  observe("", "{}", { type: "error", sequence_number: 4 }, 10);
  observe("", "[DONE]", null, 11);
  expect(stats).toMatchObject({
    frames: { [type]: 6, other: 3, error: 1, done_sentinel: 1 },
    last_event_sequence: null,
    last_event_type: "done_sentinel",
    last_sequence_number: 4,
    sequence_missing: 1,
    sequence_invalid: 2,
    sequence_regressions: 1,
    sequence_duplicates: 1,
    last_progress_elapsed_ms: 3,
    deltas: {
      [type]: {
        whitespace_bytes: 4,
        whitespace_ratio: 4 / 21,
        whitespace_only: 1,
        repeats: 1,
        longest_run: 2,
        last_delta_elapsed_ms: 6,
      },
    },
  });
});

it("counts unrecognized frames without storing provider labels, IDs, digests or arbitrary fields", () => {
  const { stats, observe } = createResponsesProgress();
  for (let i = 0; i < 10000; i++)
    observe("", "{}", { type: `private-${i}`, sequence_number: i }, i);
  expect(stats.frames).toEqual({ other: 10000 });
  const type = "response.output_text.delta";
  observe("", "{}", { type, delta: "private", item_id: "private", sequence_number: 10000 }, 10000);
  expect(Object.keys(stats.deltas[type] ?? {}).sort()).toEqual([
    "bytes",
    "empty",
    "last_delta_elapsed_ms",
    "longest_run",
    "repeats",
    "whitespace_bytes",
    "whitespace_only",
    "whitespace_ratio",
  ]);
  expect(JSON.stringify(stats)).not.toContain("private");
});

it("counts completion frames separately from fresh item completions", () => {
  const { stats, observe } = createResponsesProgress();
  const done = { type: "response.output_item.done", sequence_number: 8 };
  observe("", "{}", done, 5);
  observe("", "{}", done, 6);
  observe("", "{}", { type: "response.output_text.delta", delta: "", sequence_number: 9 }, 7);
  expect(stats).toMatchObject({
    completed_items: 1,
    frames: { "response.output_item.done": 2 },
    last_progress_elapsed_ms: 5,
    deltas: { "response.output_text.delta": { empty: 1, whitespace_ratio: null } },
  });
});
