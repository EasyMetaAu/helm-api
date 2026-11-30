import { Buffer } from "node:buffer";
import { UpstreamError } from "../provider/openai.js";
import {
  type ResponseWorkAdmission,
  type ResponseWorkLease,
  runtimeResponseWorkAdmission,
} from "../runtime/response-work-admission.js";
import type { IRResponse } from "./ir.js";

// Streaming primitives for the protocol layer (docs/05). Streaming correctness is
// Helm's #1 risk (CLAUDE.md principle 8): protocol translation of SSE events is
// NEVER passthrough — it is an explicit state machine. This module is the shared
// FRAMEWORK-AGNOSTIC foundation that every per-direction streaming transformer
// (OpenAI/Anthropic/Gemini) builds on. It contains three things:
//
//   1. `readSSE` — a generic byte-stream → SSE-frame splitter that survives chunk
//      boundaries landing on any byte (half-lines), CRLF/LF mixes, multiple events
//      crammed in one chunk, and the `[DONE]` sentinel.
//   2. `StreamState` + guards — the SHARED state object whose invariants every
//      direction obeys: a monotonic content-block index allocator, an
//      openai-index→block-index map, a temp-id→real-id upgrade table, and
//      `started/finished/closed` idempotent guards that prevent the
//      "controller already closed" bug (docs/05 pit #4) and the lost
//      `input_json_delta` class of bug (litellm #25561).
//   3. `synthesizeSSE` — a JSON→SSE synthesizer for cache hits / non-streaming
//      upstreams: it deterministically explodes ONE complete IR response into a
//      legal SSE event sequence so a streaming client is none the wiser.
//
// Per CLAUDE.md principle 1, core imports NO web framework: we use the Web-standard
// `ReadableStream`, never Hono's `streamSSE` (that wiring lives in the gateway).
// No `any`.

// —— Generic SSE reader/splitter (protocol-agnostic) ————————————————————————

/** A single decoded SSE frame: an optional `event:` name plus the joined `data:` payload. */
export interface SSEFrame {
  event?: string;
  data: string;
}

export interface SSEFrameBoundary {
  index: number;
  length: number;
}

/**
 * Find an SSE blank-line delimiter without changing the buffered wire text.
 * Waiting for both line endings avoids accepting a CRLF separator split across
 * chunks as complete, while raw relays retain the exact upstream bytes.
 */
export function nextSSEFrameBoundary(buffer: string, start = 0): SSEFrameBoundary | null {
  const lineEndingLengthAt = (index: number): number | null => {
    const char = buffer[index];
    if (char === "\n") return 1;
    if (char !== "\r") return 0;
    const next = buffer[index + 1];
    if (next === undefined) return null;
    return next === "\n" ? 2 : 1;
  };
  // A delimiter spans at most four characters. On append, callers can revisit
  // only the last three characters of an already searched, incomplete frame.
  const endings = /[\r\n]/g;
  endings.lastIndex = start;
  for (let match = endings.exec(buffer); match !== null; match = endings.exec(buffer)) {
    const index = match.index;
    const firstLength = lineEndingLengthAt(index);
    if (firstLength === null) return null;
    if (firstLength === 0) continue;
    const secondLength = lineEndingLengthAt(index + firstLength);
    if (secondLength === null) return null;
    if (secondLength > 0) return { index, length: firstLength + secondLength };
  }
  return null;
}

/** Split complete SSE frames and leave only the incomplete tail buffered. */
export function splitCompleteSSEFrames(buffer: string): { frames: string[]; tail: string } {
  const frames: string[] = [];
  let tail = buffer;
  while (true) {
    const boundary = nextSSEFrameBoundary(tail);
    if (boundary === null) return { frames, tail };
    frames.push(tail.slice(0, boundary.index));
    tail = tail.slice(boundary.index + boundary.length);
  }
}

function assertSSEFrameFits(frame: string, maxFrameBytes: number): void {
  if (maxFrameBytes === 0 || Buffer.byteLength(frame) <= maxFrameBytes) return;
  throw new UpstreamError("upstream_error", "upstream SSE frame exceeds the runtime memory budget");
}

function responseWorkError(): UpstreamError {
  return new UpstreamError(
    "upstream_error",
    "upstream response memory capacity is temporarily exhausted",
    { error: { code: "response_work_capacity_exhausted" } },
  );
}

/**
 * Holds a shared response-work lease for one incomplete SSE frame. Call `resize`
 * before appending the next decoded chunk and `release` from the reader's finally.
 * This keeps delimiter-only parsers from retaining an unbounded malformed frame.
 */
export function createSSEIncompleteFrameGuard(
  workAdmission: ResponseWorkAdmission = runtimeResponseWorkAdmission(),
): { resize(wireBytes: number): void; release(): void } {
  let lease: ResponseWorkLease | undefined;
  let released = false;
  return {
    resize(wireBytes) {
      if (released) return;
      if (wireBytes === 0) {
        lease?.release();
        lease = undefined;
        return;
      }
      if (lease === undefined) {
        const acquired = workAdmission.acquire(wireBytes);
        if (!acquired.ok) throw responseWorkError();
        lease = acquired.lease;
        return;
      }
      if (!lease.resize(wireBytes).ok) throw responseWorkError();
    },
    release() {
      if (released) return;
      released = true;
      lease?.release();
      lease = undefined;
    },
  };
}

// Per the SSE spec a frame ends at a BLANK line. `data:`/`event:` fields may
// repeat; multiple `data:` lines join with "\n". A leading single space after the
// colon is stripped. `[DONE]` is just another data payload (the caller decides).
export function parseSSEFrame(block: string): SSEFrame | null {
  let event: string | undefined;
  const dataLines: string[] = [];
  // Normalize CRLF → LF so a mixed stream splits cleanly.
  for (const rawLine of block.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "" || line.startsWith(":")) continue; // blank or comment
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") dataLines.push(value);
  }
  if (event === undefined && dataLines.length === 0) return null;
  return { ...(event !== undefined ? { event } : {}), data: dataLines.join("\n") };
}

/**
 * Generic byte-stream → SSE-frame splitter. Tolerates chunk boundaries at ANY
 * byte (half-lines across chunks), CRLF/LF mixes, and multiple events packed into
 * one chunk. Yields one `SSEFrame` per blank-line-delimited block.
 */
export async function* readSSE(
  stream: ReadableStream<Uint8Array>,
  maxFrameBytes = 0,
  workAdmission: ResponseWorkAdmission = runtimeResponseWorkAdmission(),
): AsyncIterable<SSEFrame> {
  const reader = stream.getReader();
  const acquired = workAdmission.acquire(0);
  if (!acquired.ok) {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
    throw responseWorkError();
  }
  const { lease } = acquired;
  const decoder = new TextDecoder();
  let buffer = "";
  const resize = (wireBytes: number): void => {
    if (!lease.resize(wireBytes).ok) throw responseWorkError();
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      resize(Buffer.byteLength(buffer) + value.byteLength);
      // `stream: true` keeps multibyte chars split across chunks intact.
      const searchStart = Math.max(0, buffer.length - 3);
      buffer += decoder.decode(value, { stream: true });
      let boundary = nextSSEFrameBoundary(buffer, searchStart);
      while (boundary !== null) {
        const block = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary.length);
        assertSSEFrameFits(block, maxFrameBytes);
        const frame = parseSSEFrame(block);
        if (frame !== null) yield frame;
        resize(Buffer.byteLength(buffer));
        boundary = nextSSEFrameBoundary(buffer);
      }
      assertSSEFrameFits(buffer, maxFrameBytes);
    }
    // Flush any trailing frame that wasn't terminated by a blank line.
    const decodedTail = decoder.decode();
    resize(Buffer.byteLength(buffer) + Buffer.byteLength(decodedTail));
    buffer += decodedTail;
    assertSSEFrameFits(buffer, maxFrameBytes);
    const tail = parseSSEFrame(buffer);
    if (tail !== null) yield tail;
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    // Abort / client-disconnect cleanup: release the lock without throwing.
    reader.releaseLock();
    lease.release();
  }
}

/**
 * Parse one SSE `data` payload per a protocol's split pattern. Returns `null` for
 * the `[DONE]` sentinel and any non-JSON line instead of throwing, so a strict
 * consumer can skip junk frames safely.
 */
export function parseSSEData<T = unknown>(data: string): T | null {
  const trimmed = data.trim();
  if (trimmed === "" || trimmed === "[DONE]") return null;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    return null;
  }
}

// —— Per-direction streaming state machine (shared invariants) ————————————————

/**
 * The shared state object every per-direction streaming transformer threads
 * through. Its invariants are defined ONCE here so OpenAI/Anthropic/Gemini cannot
 * diverge on them (docs/05). Any content block MUST go `start → delta* → stop`;
 * a delta before `started` or before its block is open is illegal and a strict
 * consumer drops it (pit #4). `closed` makes every further controller op a no-op.
 */
export interface StreamState {
  /** Monotonic content-block index allocator (never reused, never decremented). */
  contentIndex: number;
  /** OpenAI integer stream index → assigned content-block index (stable). */
  openaiIndexToBlockIndex: Map<number, number>;
  /** Temporary tool-call id → real id upgrade table (pit #3). */
  toolCallIdUpgrade: Map<string, string>;
  /** Whether `message_start` has been emitted. */
  started: boolean;
  /** Whether the terminal `message_delta(stop)` has been emitted. */
  finished: boolean;
  /** Whether the controller has been closed (idempotent guard, pit #4). */
  closed: boolean;
  /** Blocks that have been `start`ed but not yet `stop`ped (enforces ordering). */
  openBlocks: Set<number>;
}

/** Create a fresh, empty streaming state with all guards down. */
export function createStreamState(): StreamState {
  return {
    contentIndex: 0,
    openaiIndexToBlockIndex: new Map(),
    toolCallIdUpgrade: new Map(),
    started: false,
    finished: false,
    closed: false,
    openBlocks: new Set(),
  };
}

/**
 * Minimal controller contract — the Web-standard `ReadableStreamDefaultController`
 * surface the guards need. Declared structurally (not imported) so core stays
 * framework-agnostic and the gateway's Hono `streamSSE` controller satisfies it.
 */
export interface Controller {
  enqueue(chunk: unknown): void;
  close(): void;
}

/**
 * Idempotent enqueue guard: a no-op once the stream is `closed`, so a late event
 * (e.g. after a client disconnect) never hits a closed controller (pit #4's
 * "controller already closed").
 */
export function safeEnqueue(c: Controller, state: StreamState, chunk: unknown): void {
  if (state.closed) return;
  c.enqueue(chunk);
}

/** Idempotent close guard: closes exactly once; subsequent calls are no-ops. */
export function safeClose(c: Controller, state: StreamState): void {
  if (state.closed) return;
  state.closed = true;
  c.close();
}

// —— JSON → SSE synthesizer (cache hit / non-streaming upstream) ——————————————

const encoder = new TextEncoder();

/** Serialize one frame onto the SSE wire: optional `event:` line + `data:` line(s). */
function frameToWire(frame: SSEFrame): string {
  let out = "";
  if (frame.event !== undefined) out += `event: ${frame.event}\n`;
  // Each data line is emitted as its own `data:` field (SSE spec for multiline).
  for (const line of frame.data.split("\n")) out += `data: ${line}\n`;
  return `${out}\n`;
}

/**
 * Synthesize a complete IR response into a legal, DETERMINISTIC SSE byte stream
 * for cache hits / non-streaming upstreams. The protocol supplies `toNativeEvents`
 * (its own start → delta(s) → tool_call(s) → finish split); this function appends
 * the `[DONE]` sentinel and serializes to the wire. The client cannot tell it from
 * a real upstream stream (lossless: a consumer reassembles an equivalent response).
 */
export function synthesizeSSE(
  res: IRResponse,
  toNativeEvents: (res: IRResponse) => SSEFrame[],
): ReadableStream<Uint8Array> {
  const frames = [...toNativeEvents(res), { data: "[DONE]" }];
  let i = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const frame = frames[i];
      if (frame !== undefined) {
        controller.enqueue(encoder.encode(frameToWire(frame)));
        i += 1;
      } else {
        controller.close();
      }
    },
  });
}
