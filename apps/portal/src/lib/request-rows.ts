// Maps the portal's request row into the shared request row (`@helm/ui` RequestRows) and
// builds the words-and-figures context it prints with. The portal variant of the row: who is
// the recognised client (not a key: the portal is already scoped to one), no key filter, no
// real upstream account, and the session stays on the detail page. Pure, so it is unit-tested.
import type { RequestRowData, RequestRowsContext } from "@helm/ui";
import type { PortalRequestRow } from "./api/portal";
import { toTokenUsageView } from "./api/requests";
import { attemptCodeLabel } from "@helm/ui/lib/attempt-codes";
import { clientKindIcon, clientKindLabel } from "./format/client-kind";
import { enumLabel } from "./format/enum-labels";
import {
  formatBytes,
  formatDurationMs,
  formatTimestamp,
  formatTokens,
  formatTps,
  formatUsdFixed,
  shortRequestId,
  shortSessionLabel,
} from "./format";

type Translate = (
  key: string,
  vars?: Record<string, string | number | undefined>,
) => string;

export function toPortalRequestRow(
  row: PortalRequestRow,
  t: Translate = (key) => key,
): RequestRowData {
  const usage = toTokenUsageView(row.usage);
  const name = clientKindLabel(row.client_kind, t);
  const sessionRef = row.session_ref;
  return {
    id: row.request_id,
    ts: row.created_at,
    traceId: row.trace_id,
    status: row.status,
    streamOutcome: row.stream_outcome,
    errorClass: row.error_reason,
    fallbackCount: row.fallback_count,
    who: name
      ? {
          name,
          icon: clientKindIcon(row.client_kind),
          clientKind: row.client_kind,
        }
      : null,
    keyId: null,
    servedProvider: row.serving_provider,
    servedModel: row.served_model,
    accountLabel: null,
    requestedModel: row.requested_model,
    requestedReasoningEffort: row.requested_reasoning_effort,
    session: sessionRef
      ? { ref: sessionRef, label: row.session_label ?? sessionRef }
      : null,
    lane: row.lane,
    decidedBy: row.decided_by,
    taskType: null,
    complexity: null,
    reasoningEffort: row.reasoning_effort,
    usage: {
      input: usage.input,
      output: usage.output,
      cached: usage.cached,
      cacheCreation: usage.cacheCreation,
      nonCached: usage.nonCached,
      estimated: false,
    },
    costUsd: row.cost_usd,
    costEstimated: false,
    apiEquivalent: false,
    latencyMs: row.latency_ms,
    tps: row.tps,
    requestBodyBytes: null,
  };
}

/** The translation and formatting the rows print with, for the active language. */
export function portalRequestsContext(
  t: Translate,
  locale: string,
): RequestRowsContext {
  return {
    t: (key, vars) => t(key, vars),
    formatTime: (ts) => formatTimestamp(ts, locale),
    formatDuration: formatDurationMs,
    formatCost: formatUsdFixed,
    formatTokens,
    formatTps: (n) => formatTps(n, (value) => t("{value} tok/s", { value })),
    formatBytes,
    shortId: shortRequestId,
    shortSession: shortSessionLabel,
    label: (kind, value) => {
      if (kind === "error") return t(attemptCodeLabel(value));
      return t(enumLabel(kind, value));
    },
  };
}
