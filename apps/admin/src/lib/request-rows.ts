// Maps the admin's request list item into the shared request row (`@helm/ui` RequestRows)
// and builds the words-and-figures context the row prints with. Pure, so both are unit-tested.
import type { RequestRowData, RequestRowsContext } from '@helm/ui';
import { clientIconName } from '@helm/ui';
import type { RequestListItem } from '$lib/api/requests.js';
import { attemptCodeLabel } from '$lib/format/attempt-codes.js';
import { enumLabel } from '$lib/format/enum-labels.js';
import { servingAccountLabel } from '$lib/format/serving-account.js';
import {
  formatBytes,
  formatDurationMs,
  formatTimestamp,
  formatTokens,
  formatTps,
  formatUsdFixed,
  shortRequestId,
  shortSessionLabel,
} from '$lib/format.js';

type Translate = (key: string, vars?: Record<string, string | number | undefined>) => string;

/** One list item as a shared row. `privacy` hides the real upstream account name. */
export function toRequestRow(item: RequestListItem, privacy: boolean): RequestRowData {
  const keyLabel = item.key_name ?? item.key_prefix;
  const estimated = item.usage.measurement === 'estimated_partial';
  return {
    id: item.request_id,
    ts: item.ts,
    traceId: item.trace_id,
    status: item.status,
    streamOutcome: item.stream_outcome,
    errorClass: item.error_class ?? null,
    fallbackCount: item.fallback_count,
    who: { name: keyLabel, icon: clientIconName(item.client_kind, keyLabel), clientKind: item.client_kind },
    keyId: item.key_id ?? null,
    servedProvider: item.served_provider,
    servedModel: item.final_model,
    accountLabel: item.serving_account ? servingAccountLabel(item.serving_account, privacy) : null,
    requestedModel: item.requested_model,
    requestedReasoningEffort: item.requested_reasoning_effort,
    session: item.session ? { ref: item.session.ref, label: item.session.label } : null,
    lane: item.lane,
    decidedBy: item.decided_by,
    taskType: item.task_type,
    complexity: item.complexity,
    reasoningEffort: item.reasoning_effort,
    usage: {
      input: item.usage.input,
      output: item.usage.output,
      cached: item.usage.cached,
      cacheCreation: item.usage.cacheCreation,
      nonCached: item.usage.nonCached,
      estimated,
    },
    costUsd: item.cost_usd,
    costEstimated: estimated,
    apiEquivalent: estimated && item.serving_account !== null,
    latencyMs: item.latency_ms,
    tps: item.tps,
    requestBodyBytes: item.request_body_bytes,
  };
}

/** The translation and formatting the rows print with, for the active language. */
export function requestRowsContext(t: Translate, locale: string): RequestRowsContext {
  return {
    t: (key, vars) => t(key, vars),
    formatTime: (ts) => formatTimestamp(ts, locale),
    formatDuration: formatDurationMs,
    formatCost: formatUsdFixed,
    formatTokens,
    formatTps: (n) => formatTps(n, (value) => t('{value} tok/s', { value })),
    formatBytes,
    shortId: shortRequestId,
    shortSession: shortSessionLabel,
    label: (kind, value) => {
      if (kind === 'error') return t(attemptCodeLabel(value));
      return t(enumLabel(kind, value));
    },
  };
}
