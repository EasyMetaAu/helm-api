import type { ClientKind, DecisionRecord, ProviderAttempt } from "@helm/shared";
import { inboundClientKind } from "../middleware/relay-client-identity.js";
import { tokenBreakdownFromUsage } from "./payload-capture.js";

// Shared telemetry helpers for model-pinned media routes. They bypass the
// classify→lane→fallback pipeline, so they build a minimal DecisionRecord with a
// fixed passthrough classifier.

// Image generation has no classification — a fixed passthrough classifier, mirroring
// route-request.ts's explicit-passthrough records.
export const PASSTHROUGH_CLASSIFIER: DecisionRecord["classifier"] = {
  task_type: "passthrough",
  complexity: "passthrough",
  confidence: 1,
  decided_by: "default",
  rules_confidence: null,
  eval_cache_hit: null,
  eval_model: null,
  eval_latency_ms: null,
  fallback_reason: null,
  constraints: {},
  explanation: [],
};

export function numField(o: Record<string, unknown> | null, ...keys: string[]): number | null {
  if (o === null) return null;
  for (const k of keys) {
    const v = o[k];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) return v;
  }
  return null;
}

// DecisionRecord for a model-pinned image request, chain-aware: a single bare-model
// request produces a one-row chain; an image LANE produces one row per attempted /
// skipped provider, with `final` bound to the alias that actually SERVED (cost
// attribution in /admin/requests keys on the served leaf, not the requested lane).
// All derived fields (latency total, fallback count, cost) are computed FROM the
// attempts array, mirroring how the chat executor's attempts become a DecisionRecord.
export function buildImageDecision(p: {
  /** Server-generated storage/audit id. Never sourced from client correlation headers. */
  requestId: string;
  /** Client-facing correlation id. */
  traceId: string;
  keyPrefix: string | null;
  requested: string; // the client-sent id (lane name OR bare model)
  selectedLane: string; // the lane name, or "image" for a bare model
  candidateChain: string[]; // the full expanded chain (alias order)
  attempts: ProviderAttempt[]; // ALL rows: skipped / failed / served
  served: { alias: string; providerModel: string } | null; // null on terminal error
  finalErrorClass: string | null; // the terminal error class (error case)
  usage: Record<string, unknown> | null; // the SERVED upstream body's usage
  policyReason?: string;
  clientKind?: ClientKind;
}): DecisionRecord {
  const usage = p.usage === null ? null : tokenBreakdownFromUsage(p.usage);
  const hasUsageEvidence = usage !== null && Object.values(usage).some((value) => value !== null);
  const attempted = p.attempts.filter((a) => !a.skipped);
  const costed = p.attempts.filter((a) => a.cost_usd !== null);
  const completionUsd =
    costed.length > 0 ? costed.reduce((sum, a) => sum + (a.cost_usd ?? 0), 0) : null;
  return {
    request_id: p.requestId,
    trace_id: p.traceId,
    client_kind: p.clientKind ?? inboundClientKind(),
    requested_model: p.requested,
    protocol: null,
    key_prefix: p.keyPrefix,
    classifier: PASSTHROUGH_CLASSIFIER,
    policy: { matched_policy_id: null, reason: p.policyReason ?? "image_generation" },
    lane: { selected_lane: p.selectedLane, candidate_chain: p.candidateChain },
    provider_attempts: p.attempts,
    final:
      p.served !== null
        ? {
            model_alias: p.served.alias,
            provider_model: p.served.providerModel,
            status: "ok",
            error_reason: null,
          }
        : {
            model_alias: null,
            provider_model: null,
            status: "error",
            error_reason: p.finalErrorClass,
            error_detail: attempted.at(-1)?.error_detail ?? null,
          },
    latency_total_ms: p.attempts.reduce((sum, a) => sum + a.latency_ms, 0),
    fallback_count: Math.max(0, attempted.length - 1),
    cost_breakdown:
      p.served !== null
        ? { eval_usd: null, completion_usd: completionUsd, total_usd: completionUsd }
        : { eval_usd: null, completion_usd: null, total_usd: null },
    memory: null,
    usage: hasUsageEvidence ? usage : null,
    stream_outcome: null,
    generation_ms: null,
    serving_account: null,
  };
}
