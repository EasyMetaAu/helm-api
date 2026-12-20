import { createHash } from "node:crypto";
import {
  ResponsesDeltaTypeSchema,
  ResponsesFrameTypeSchema,
  type ResponsesProgress,
} from "@helm/shared";

type FrameType = keyof ResponsesProgress["frames"];
type DeltaType = keyof ResponsesProgress["deltas"];

function index(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function classify(event: string, data: string, record: Record<string, unknown> | null): FrameType {
  if (data === "[DONE]") return "done_sentinel";
  const type = typeof record?.type === "string" ? record.type : event;
  if (
    type === "ping" ||
    type === "heartbeat" ||
    type === "keep-alive" ||
    (type === "" && data === "")
  )
    return "keepalive";
  return Object.hasOwn(ResponsesFrameTypeSchema.enum, type) ? (type as FrameType) : "other";
}

// Count UTF-8 bytes of whitespace even inside mixed chunks, without building
// another string proportional to the whole delta. Most chunks contain no spaces.
function whitespaceBytes(delta: string, bytes: number): number {
  if (!/\s/u.test(delta)) return 0;
  if (!/\S/u.test(delta)) return bytes;
  let total = 0;
  for (const match of delta.matchAll(/\s+/gu)) total += Buffer.byteLength(match[0]);
  return total;
}

/** Route-owned: the abort path can record before streamIR's finally runs.
 * Only the numeric aggregates and fixed labels in stats reach the decision. */
export function createResponsesProgress() {
  const stats: ResponsesProgress = {
    frames: {},
    deltas: {},
    last_event_type: null,
    last_event_sequence: null,
    last_sequence_number: null,
    sequence_gaps: 0,
    sequence_duplicates: 0,
    sequence_regressions: 0,
    sequence_missing: 0,
    sequence_invalid: 0,
    completed_items: 0,
    last_progress_elapsed_ms: null,
  };
  let previousDigest: string | null = null;
  let run = 0;
  let highest = -1;

  function observe(
    event: string,
    data: string,
    record: Record<string, unknown> | null,
    elapsedMs: number,
  ) {
    const type = classify(event, data, record);
    stats.frames[type] = (stats.frames[type] ?? 0) + 1;
    stats.last_event_type = type;
    stats.last_event_sequence = null;
    if (type === "keepalive" || type === "done_sentinel") return;

    const n = record?.sequence_number;
    let fresh = true;
    if (typeof n === "number" && Number.isSafeInteger(n) && n >= 0) {
      if (highest >= 0) {
        if (n === highest || n === stats.last_sequence_number) stats.sequence_duplicates++;
        else if (n < highest) stats.sequence_regressions++;
        else if (n > highest + 1) stats.sequence_gaps++;
      }
      fresh = n > highest;
      highest = Math.max(highest, n);
      stats.last_event_sequence = n;
      stats.last_sequence_number = n;
    } else if (n === undefined) stats.sequence_missing++;
    else stats.sequence_invalid++;

    if (fresh && type === "response.output_item.done") {
      stats.completed_items++;
      stats.last_progress_elapsed_ms = elapsedMs;
    }
    if (!Object.hasOwn(ResponsesDeltaTypeSchema.enum, type) || typeof record?.delta !== "string") {
      previousDigest = null;
      return;
    }
    const delta = record.delta;
    const key = type as DeltaType;
    stats.deltas[key] ??= {
      bytes: 0,
      whitespace_bytes: 0,
      whitespace_ratio: null,
      empty: 0,
      whitespace_only: 0,
      repeats: 0,
      longest_run: 0,
      last_delta_elapsed_ms: null,
    };
    const metrics = stats.deltas[key];
    metrics.last_delta_elapsed_ms = elapsedMs;
    if (!delta.length) {
      metrics.empty++;
      previousDigest = null;
      return;
    }
    const bytes = Buffer.byteLength(delta);
    const whitespace = whitespaceBytes(delta, bytes);
    metrics.bytes += bytes;
    metrics.whitespace_bytes += whitespace;
    metrics.whitespace_ratio = metrics.whitespace_bytes / metrics.bytes;
    if (bytes === whitespace) metrics.whitespace_only++;

    // Compare identities only across adjacent deltas in the same output channel.
    // One ephemeral digest avoids retaining the previous body or arbitrary item ID.
    const id = typeof record.item_id === "string" ? record.item_id : "";
    const digest = createHash("sha256")
      .update(
        `${type}:${index(record.output_index)}:${index(record.content_index)}:${index(record.summary_index)}:${id.length}:`,
      )
      .update(id, "utf16le")
      .update(delta, "utf16le")
      .digest("hex");
    if (digest === previousDigest) {
      run++;
      metrics.repeats++;
    } else {
      run = 1;
      if (fresh && bytes !== whitespace) stats.last_progress_elapsed_ms = elapsedMs;
    }
    previousDigest = digest;
    metrics.longest_run = Math.max(metrics.longest_run, run);
  }
  return { stats, observe };
}
