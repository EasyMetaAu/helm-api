import { createHash } from "node:crypto";
import type { SessionEventHead } from "./ports.js";

// Read-side reconstruction moved to @helm/shared (browser-safe, zero node builtins)
// so the admin UI can rebuild transcripts client-side. Re-exported here to keep the
// core barrel and existing callers unchanged.
export {
  restoreSessionRequestJson,
  restoreSessionRevisionJson,
  type SessionRevisionForRestore,
} from "@helm/shared";

export interface SessionRequestDelta {
  eventKey: "messages" | "contents" | "input";
  retainCount: number;
  eventsJson: string;
  envelopeJson: string;
  fidelity: "verbatim" | "semantic";
  previousResponseId: string | null;
  eventCount: number;
  eventHash: string;
}

const EVENT_KEYS = ["messages", "contents", "input"] as const;

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("session request must be a JSON object");
  return value as Record<string, unknown>;
}

function eventKey(request: Record<string, unknown>): SessionRequestDelta["eventKey"] {
  const key = EVENT_KEYS.find((candidate) => candidate in request);
  if (!key) throw new Error("session request has no messages, contents, or input");
  return key;
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [value];
}

// Hash the original JSON array once. Finalize a copy at the old boundary
// before writing the comma, preserving the digest of existing session heads.
function hashEvents(events: readonly unknown[], previous?: Omit<SessionEventHead, "requestId">) {
  const hash = createHash("sha256").update("[");
  let retainCount = 0;
  for (let index = 0; index < events.length; index++) {
    if (index > 0) {
      if (
        previous?.eventCount === index &&
        hash.copy().update("]").digest("hex") === previous.eventHash
      ) {
        retainCount = index;
      }
      hash.update(",");
    }
    hash.update(JSON.stringify(events[index]) ?? "null");
  }
  const eventHash = hash.update("]").digest("hex");
  if (previous?.eventCount === events.length && previous.eventHash === eventHash) {
    retainCount = events.length;
  }
  return { eventHash, retainCount };
}

// Split only the client event carrier; every other request field remains in the
// envelope. This deliberately preserves semantics rather than original whitespace.
export function splitSessionRequestJson(
  requestJson: string,
  previousHead?: Omit<SessionEventHead, "requestId">,
): SessionRequestDelta {
  const request = record(JSON.parse(requestJson));
  const key = eventKey(request);
  const current = array(request[key]);
  const hasPreviousResponse =
    typeof request.previous_response_id === "string" && request.previous_response_id.trim() !== "";
  const previousResponseId = hasPreviousResponse ? (request.previous_response_id as string) : null;
  const { eventHash, retainCount } = hashEvents(
    current,
    !hasPreviousResponse && previousHead?.eventKey === key ? previousHead : undefined,
  );
  // Keep the carrier with an empty array so recovery can identify its protocol
  // shape without another column (and without a reserved JSON metadata field).
  const envelope = { ...request, [key]: [] };
  return {
    eventKey: key,
    retainCount,
    eventsJson: JSON.stringify(current.slice(retainCount)),
    envelopeJson: JSON.stringify(envelope),
    fidelity: "semantic",
    previousResponseId,
    eventCount: current.length,
    eventHash,
  };
}
