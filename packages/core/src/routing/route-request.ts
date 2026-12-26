import type { ResponsesToolTranslationCapture } from "@helm/shared";
import {
  type AttemptErrorDetail,
  type DecisionRecord,
  type HelmError,
  type InternalRequest,
  JEV_DECISION_LANE,
  makeHelmError,
  type NativePassthroughMutationLedger,
  type ReasoningEffort,
  type RoutingSignal,
} from "@helm/shared";
import { expandLaneChain, lanePriorityMembers } from "../lanes/expand-chain.js";
import type { LanesConfig } from "../lanes/schema.js";
import { type BlockedModelMatcher, createBlockedModelMatcher } from "../model-blocking.js";
import { correlationTraceId } from "../telemetry/decision.js";
import { type Classification as ResolverClassification, resolveLane } from "./lane-resolver.js";
import { type ModelAliasMap, resolveLegacyClaudeAlias, resolveModelAlias } from "./model-alias.js";
import {
  applyCaps,
  evaluatePolicies,
  intersectAllowedLanes,
  LANE_RANK,
  type PolicyContext,
} from "./policy-engine.js";
import type { PoliciesConfig } from "./policy-schema.js";
import { promoteRequestedModel } from "./promote-requested-model.js";

// routeRequest — the SINGLE, framework-agnostic orchestrator for one request
// (CLAUDE.md principle 1: NO web framework import here — Hono/SSE adaptation
// lives only in apps/gateway). It wires the pipeline of docs/02:
//   exact lane/model? → compatibility alias? → classify → policy → lane-resolver(+caps) → chain
//   expansion → execute(capability filter + circuit breaker + fallback) →
//   DecisionRecord → log.
//
// Two invariants from the spec it is responsible for:
//   • fail-open (principle 3): when classify throws, degrade to `balanced`
//     (decided_by:"default") and keep routing — never surface a 5xx. Only the
//     execute() layer's "all providers failed" yields a structured error.
//   • streaming correctness (principle 8): for stream:true it passes the
//     executor's stream handle straight through, UNBUFFERED — routeRequest never
//     drains the iterator (SSE event order/boundaries stay byte-identical).
//
// The two fallbacks stay separate (principle 5): CLASSIFICATION fallback
// (classifier.decided_by → "default" → balanced) and EXECUTION fallback
// (provider_attempts within the chain) are distinct DecisionRecord fields,
// assembled here without conflation.

// Classifier output consumed by the orchestrator (superset of the resolver's
// minimal `Classification`). Mirrors @helm/shared ClassifierDecision plus the
// fields the resolver/policy engine read; the classifier adapter (classifier.
// engine + cascade) produces this, already fail-open internally.
export interface Classification {
  task_type: string;
  complexity: "simple" | "medium" | "complex";
  confidence: number;
  // `fallback` = Layer-3 cascade balanced sink (eval disabled / failed open);
  // `default` = the orchestrator's hard fail-open when classify itself throws.
  decided_by: "rules" | "eval" | "default" | "fallback";
  // Layer-2 eval observability (principle 5; never the execution fallback):
  //   eval_cache_hit — true on a Layer-2 cache hit; null when eval did not run.
  //   fallback_reason — set ONLY on decided_by==="fallback" (eval_disabled /
  //     eval_<reason>); null otherwise.
  //   eval_usd — Layer-2 small-model self-cost, known ONLY when eval actually
  //     ran (the eval client surfaces it). Null when eval did not run; kept
  //     SEPARATE from completion cost in cost_breakdown (docs/07; principle 5).
  //   eval_model — the internal small-model id that judged the lane; non-null
  //     whenever eval ran (decided OR failed open), null otherwise.
  //   eval_latency_ms — Layer-2 call latency; non-null whenever eval ran.
  //   rules_confidence — the LAYER-1 gate confidence; differs from `confidence`
  //     on decided_by==="eval" (where the eval verdict replaced the rules one).
  rules_confidence?: number | null;
  eval_cache_hit?: boolean | null;
  fallback_reason?: string | null;
  eval_usd?: number | null;
  eval_model?: string | null;
  eval_latency_ms?: number | null;
  constraints: {
    needs_json?: boolean;
    needs_tools?: boolean;
    needs_vision?: boolean;
    [k: string]: unknown;
  };
  explanation: unknown[];
}

// The resolved execution plan handed to execute(). For explicit MODEL
// passthrough the chain is exactly [explicit_model]; for an explicit LANE
// (model field names a lane, docs/04) and for classified routing it is the
// selected lane's primary plus its (recursively expanded, deduped, cycle-safe)
// fallback aliases — explicit_model stays null in both lane cases.
export interface ExecutionPlan {
  selected_lane: string;
  candidate_chain: string[];
  /** Authorized members of an explicitly opted-in text lane, before capability preflight. */
  shared_priority_members?: string[];
  explicit_model: string | null;
}

// One provider attempt row — field-for-field aligned with @helm/shared
// ProviderAttemptSchema and executor/attempt-record's AttemptRecord so it threads
// straight into the decision record.
export interface ProviderAttempt {
  alias: string;
  skipped: boolean;
  skip_reason: string | null;
  status: "ok" | "error";
  error_class: string | null;
  latency_ms: number;
  cost_usd: number | null;
  /** Upstream failure detail for THIS attempt (admin-debug-error-detail). Non-null
   *  only for a genuine upstream failure; null for ok/skipped rows. Redacted. */
  error_detail: AttemptErrorDetail | null;
  // ——— Native-protocol-passthrough telemetry (issue #217) ———
  // Per-attempt trail for the verbatim-forward decision, field-for-field aligned
  // with @helm/shared ProviderAttemptSchema. All OPTIONAL so okRow/skipRow spreads
  // and legacy rows typecheck without these. DecisionRecord stays body-free
  // (principle 7): protocol/name metadata only, never request/response content.
  passthrough_considered?: boolean;
  passthrough_used?: boolean;
  passthrough_disable_reason?: string | null;
  source_protocol?: InternalRequest["protocol"] | null;
  target_provider_protocol?: InternalRequest["protocol"] | null;
  response_protocol?: InternalRequest["protocol"] | null;
  provider_name?: string | null;
  provider_model?: string | null;
  passthrough_mutations?: NativePassthroughMutationLedger;
  /** Body-free translated-path request shims/warnings (field names + counters only). */
  request_mutations?: NativePassthroughMutationLedger;
  outbound_requests?: import("@helm/shared").OutboundRequestAudit[];
}

// What execute() returns: the provider_attempts trail, the final landing, and
// (exactly one of) a non-stream body or a stream handle. The stream handle is
// an opaque AsyncIterable the orchestrator forwards untouched (principle 8).
export interface ExecuteOutcome {
  attempts: ProviderAttempt[];
  final:
    | { status: "ok"; alias: string; providerModel: string }
    | { status: "error"; error: HelmError };
  body: unknown | null;
  stream: AsyncIterable<string> | null;
  // Native protocol passthrough (issue #217): true when `body` is the upstream's
  // VERBATIM native response (NOT an OpenAI-Chat IR body). The presentation surface
  // reads this to BYPASS `openAIBodyToIR`/`transformResponseOut` and return the
  // native body to the client untouched. Absent/false → the normal translate path.
  nativePassthrough?: boolean;
  // The EXACT serialized request body bytes forwarded upstream for the SERVED attempt
  // — AFTER memory injection + protocol translation (provider-native shape, model
  // patched to the resolved upstream id). Captured at the provider's HTTP boundary, so
  // it is the real wire body the model received, NOT the pre-translation adapter input.
  // null when no provider served. The gateway records it to the payload table; never logged.
  upstreamRequest?: string | null;
  // Safe request-scoped upstream response headers captured on the served attempt.
  responseMetadata?: Readonly<Record<string, string>>;
  responsesToolTranslation?: ResponsesToolTranslationCapture;
}

// The orchestrator's return value: the executor outcome enriched with the
// assembled DecisionRecord and a flattened final/error for the HTTP adapter.
export interface ExecutionResult {
  decision: DecisionRecord;
  final: { status: "ok"; alias: string } | { status: "error" };
  body: unknown | null;
  stream: AsyncIterable<string> | null;
  error: HelmError | null;
  // Forwarded from ExecuteOutcome.nativePassthrough (issue #217): true when `body`
  // is the upstream's verbatim native response, so the gateway skips response
  // translation. Only set on the ok branch.
  nativePassthrough?: boolean;
  // Forwarded from ExecuteOutcome.upstreamRequest: the EXACT serialized wire body sent
  // upstream for the served attempt (post inject + translation). The gateway writes it
  // verbatim to the captured payload. Only set on the ok branch.
  upstreamRequest?: string | null;
  // Forwarded request-scoped response headers from the served attempt.
  responseMetadata?: Readonly<Record<string, string>>;
  responsesToolTranslation?: ResponsesToolTranslationCapture;
}

export interface RouteDeps {
  /** classifier.engine adapter — internally fail-open (throwing here is still
   *  caught and degraded to balanced). */
  classify: (req: InternalRequest) => Promise<Classification>;
  policies: PoliciesConfig;
  lanes: LanesConfig;
  /** Operator-chosen terminal fallback lane (admin "System Settings",
   *  runtime.default_lane). Passed to the lane resolver and used ONLY at the
   *  fail-open terminal — honoured if the lane exists, else "balanced". Absent
   *  (headless core / tests) → "balanced". See lane-resolver.ResolveLaneInput. */
  defaultLane?: string;
  /** executor.fallback adapter — capability filter + circuit breaker + chain
   *  execution. Non-stream → body; stream → stream handle. */
  execute: (plan: ExecutionPlan, req: InternalRequest) => Promise<ExecuteOutcome>;
  now: () => Date;
  /** telemetry sink — record is ALREADY redacted upstream is the caller's job;
   *  this never logs plaintext key/payload (principle 7). */
  log: (record: DecisionRecord) => void;
  /** Is this string a model the deployment can actually serve? Used ONLY to
   *  validate an explicit-model passthrough (allow_custom_model): an unknown
   *  model is rejected with invalid_request instead of silently falling through
   *  to the default provider (docs/04 — strict, no silent fallback). The gateway
   *  wires it from registry + live OAuth curation + provider-prefix structure;
   *  absent (headless core / tests) → validation is skipped. Lane names are
   *  checked FIRST and never reach this. */
  isKnownModel?: (alias: string) => boolean;
  isExplicitOnlyModel?: (alias: string) => boolean;
  /** Is this an IMAGE-GENERATION model (catalog `capabilities.outputImage`)? An
   *  image model is ALWAYS model-pinned to its exact alias — for ANY key, ahead of
   *  the model-alias glob shim and classification (plan() §0) — because it has no
   *  "auto"/classify semantics (the client names it exactly, like the
   *  /v1/images/generations endpoint). Pinning routes a native-Gemini image request
   *  to its provider via native passthrough (responseModalities → inlineData) instead
   *  of a `gemini-*flash*` glob swallowing it onto a text lane. The gateway wires it
   *  from the catalog; absent (headless core / tests) → no image pinning. */
  isImageModel?: (model: string) => boolean;
  /** Operator-configured virtual model-name map (docs/04 compatibility shim).
   *  After exact configured lanes and deployment-known models have had priority,
   *  rewrites an inbound VENDOR model id (e.g. Claude Code's "claude-opus-4-8")
   *  onto a LANE name or "auto" for an allow_custom_model key. Targets are validated
   *  at boot (the gateway calls validateModelAliasTargets) to be a known lane or
   *  "auto", fail-closed. Absent
   *  (headless core / tests) → no rewrite. See model-alias.resolveModelAlias for
   *  the exact/glob match order. */
  modelAliases?: ModelAliasMap;
  /** Opt-in Agentic Signals feedback. Reads aggregated, redacted signal rows and
   *  may promote a degraded ranked lane to a healthier stronger ranked lane,
   *  never overriding explicit passthrough, policy pins, budget degradation, or
   *  policy/key caps. Signal reads are fail-open. */
  signalFeedback?: RoutingSignalFeedbackDeps;
}

export interface RouteOptions {
  /** From the API key's caps (auth). Gates explicit-model passthrough (docs/04). */
  allowCustomModel?: boolean;
  /** Display prefix of the resolved auth key (e.g. helm_live_ab12) for the Debug
   *  UI key column. PREFIX ONLY — never the plaintext key (principle 7). The
   *  gateway threads it from the auth identity; null/undefined when unknown. */
  keyPrefix?: string | null;
  /** Per-key lane caps from the API key's auth record (docs/04). The OUTER,
   *  non-negotiable bound: applied LAST (after policy caps) so it wins even over
   *  a policy use_lane pin. allowedLanes null = unconstrained; keyCaps itself
   *  undefined = no-op (existing callers unaffected). The gateway handlers thread
   *  it from the auth identity.
   *
   *  `degradeLane` is the DYNAMIC over-budget action (docs/06 "usage budgets"):
   *  null in the normal case, but set to the key's degrade lane (e.g. "economy")
   *  for THIS request when the key is over its usage budget. It FORCES the request
   *  onto that lane (a forced selection, not a rank ceiling) — so it works for any
   *  target lane (ranked OR a task lane) and cannot be bypassed by explicit-model
   *  passthrough (passthrough is suppressed while degrading). The forced lane is
   *  still clamped to `allowedLanes` (the harder security bound). */
  keyCaps?: {
    allowedLanes: string[] | null;
    degradeLane?: string | null;
    /** A dollar budget requires a model with a known price or pre-call bound. */
    spendCapped?: boolean;
    /** Case-insensitive model id patterns this key may never use, including lane/fallback chains. */
    blockedModels?: string[] | null;
  };
}

export interface RoutingSignalFeedbackDeps {
  enabled: boolean;
  getSignal: (taskType: string, lane: string) => Promise<RoutingSignal | null>;
  minSamples?: number;
  maxErrorRate?: number;
  maxFallbackRate?: number;
  minSuccessRateDelta?: number;
}

interface SignalFeedbackThresholds {
  minSamples: number;
  maxErrorRate: number;
  maxFallbackRate: number;
  minSuccessRateDelta: number;
}

interface SignalFeedbackAdjustment {
  lane: string;
  explanation: Record<string, unknown>;
}

const DEFAULT_SIGNAL_FEEDBACK: SignalFeedbackThresholds = {
  minSamples: 20,
  maxErrorRate: 0.25,
  maxFallbackRate: 0.5,
  minSuccessRateDelta: 0.15,
};

// Fail-open classification default (principle 3 + 5): a degraded classifier
// result that pins `balanced` via the resolver's decided_by==="default" path.
function defaultClassification(): Classification {
  return {
    task_type: "general",
    complexity: "medium",
    confidence: 0,
    decided_by: "default",
    constraints: {},
    explanation: [],
  };
}

// Run classify with a hard fail-open boundary: any throw degrades to the default
// classification rather than bubbling into a 5xx.
async function classifySafe(
  req: InternalRequest,
  classify: RouteDeps["classify"],
): Promise<Classification> {
  try {
    return await classify(req);
  } catch {
    return defaultClassification();
  }
}

// Expand a selected lane into an ordered candidate chain (primary/fallback,
// recursive lane refs, deduped, cycle-safe). The implementation lives in
// lanes/expand-chain so routing and the public model listing share one
// definition (docs/04).
const expandChain = expandLaneChain;

// Build the PolicyContext the engine matches on, from the classification.
function policyContext(cls: Classification): PolicyContext {
  return {
    task_type: cls.task_type,
    complexity: cls.complexity,
    needs_json: cls.constraints.needs_json === true,
    needs_tools: cls.constraints.needs_tools === true,
    needs_vision: cls.constraints.needs_vision === true,
    // project_id is a MEMORY-scope field (client-controlled via the x-project-id
    // header, docs/08), NOT a trusted routing attribute — sourcing the client value
    // here would let any caller spoof a project_id policy to change lane/cost. It is
    // always null until a trusted (auth/account) project source exists.
    project_id: null,
  };
}

// PolicyContext for an alias-mapped lane (step 0a). An alias request is NOT
// classified, so every classifier dimension is neutral: `task_type:"passthrough"`
// (matches no shipped task policy) and `complexity:null` (matches no complexity
// policy). Only an unconstrained / global-cap policy can bind here; the key's own
// `allowed_lanes` whitelist is still applied separately by the caller.
function aliasPolicyContext(): PolicyContext {
  return {
    task_type: "passthrough",
    complexity: null,
    needs_json: false,
    needs_tools: false,
    needs_vision: false,
    project_id: null,
  };
}

// Narrow the orchestrator classification to the resolver's minimal shape.
function forResolver(cls: Classification): ResolverClassification {
  return {
    task_type: cls.task_type,
    complexity: cls.complexity,
    decided_by: cls.decided_by,
    constraints: cls.constraints,
  };
}

interface PlanDecision {
  plan: ExecutionPlan;
  classifier: DecisionRecord["classifier"];
  policy: DecisionRecord["policy"];
  forcedReasoningEffort: ReasoningEffort | null;
  /** Layer-2 eval self-cost (USD), non-null ONLY when eval ran. Threaded into
   *  cost_breakdown.eval_usd, kept separate from completion cost (principle 5). */
  evalUsd: number | null;
}

// A routing decision rejected BEFORE execution (unknown explicit model, lane not
// in the key's allowed_lanes, or blocked_models removing every candidate). Carries
// everything needed to log a complete error DecisionRecord without executing.
interface PlanRejection {
  reject: HelmError;
  selectedLane: string;
  candidateChain?: string[];
  classifier?: DecisionRecord["classifier"];
  policy?: DecisionRecord["policy"];
  forcedReasoningEffort?: ReasoningEffort | null;
  evalUsd?: number | null;
}

function isRejection(p: PlanDecision | PlanRejection): p is PlanRejection {
  return "reject" in p;
}

function hasLane(lanes: LanesConfig, lane: string): boolean {
  return Object.hasOwn(lanes, lane);
}

function signalThresholds(feedback: RoutingSignalFeedbackDeps): SignalFeedbackThresholds {
  return {
    minSamples: feedback.minSamples ?? DEFAULT_SIGNAL_FEEDBACK.minSamples,
    maxErrorRate: feedback.maxErrorRate ?? DEFAULT_SIGNAL_FEEDBACK.maxErrorRate,
    maxFallbackRate: feedback.maxFallbackRate ?? DEFAULT_SIGNAL_FEEDBACK.maxFallbackRate,
    minSuccessRateDelta:
      feedback.minSuccessRateDelta ?? DEFAULT_SIGNAL_FEEDBACK.minSuccessRateDelta,
  };
}

function signalSummary(signal: RoutingSignal): Record<string, unknown> {
  return {
    samples: signal.samples,
    success_rate: signal.successRate,
    fallback_rate: signal.fallbackRate,
    error_rate: signal.errorRate,
    p95_latency_ms: signal.p95LatencyMs,
    avg_cost_usd: signal.avgCostUsd,
    updated_at: signal.updatedAt,
  };
}

function blockedModelMatcherForCaps(keyCaps: RouteOptions["keyCaps"]): BlockedModelMatcher | null {
  return createBlockedModelMatcher(keyCaps?.blockedModels);
}

function laneHasPermittedModel(
  lane: string,
  lanes: LanesConfig,
  keyCaps: RouteOptions["keyCaps"],
): boolean {
  const blocked = blockedModelMatcherForCaps(keyCaps);
  if (blocked === null) return true;
  return expandChain(lane, lanes).some((alias) => !blocked.matches(alias));
}

function isDegradedSignal(signal: RoutingSignal, thresholds: SignalFeedbackThresholds): boolean {
  if (signal.samples < thresholds.minSamples) return false;
  return (
    signal.errorRate >= thresholds.maxErrorRate || signal.fallbackRate >= thresholds.maxFallbackRate
  );
}

function isHealthyPromotion(
  candidate: RoutingSignal,
  current: RoutingSignal,
  thresholds: SignalFeedbackThresholds,
): boolean {
  if (candidate.samples < thresholds.minSamples) return false;
  if (candidate.errorRate >= thresholds.maxErrorRate) return false;
  if (candidate.fallbackRate >= thresholds.maxFallbackRate) return false;
  return candidate.successRate >= current.successRate + thresholds.minSuccessRateDelta;
}

function strongerRankedLanes(selectedLane: string, lanes: LanesConfig): string[] {
  const selectedRank = LANE_RANK[selectedLane];
  if (selectedRank === undefined) return [];
  return Object.entries(LANE_RANK)
    .filter(([lane, rank]) => rank > selectedRank && hasLane(lanes, lane))
    .sort(([, a], [, b]) => a - b)
    .map(([lane]) => lane);
}

function candidateAllowedByCaps(
  candidateLane: string,
  lanes: LanesConfig,
  policyOutcome: ReturnType<typeof evaluatePolicies>,
  keyCaps: RouteOptions["keyCaps"],
): boolean {
  const capped = applyCaps(candidateLane, {
    ...policyOutcome,
    allowed_lanes: intersectAllowedLanes(policyOutcome.allowed_lanes, keyCaps?.allowedLanes),
  });
  if (capped !== candidateLane) return false;
  return laneHasPermittedModel(candidateLane, lanes, keyCaps);
}

// Budget degradation is a cost-control boundary, not ordinary lane selection.
// Generic applyCaps may choose the weakest allowed lane even when it is stronger
// than the requested candidate (valid for an entitlement whitelist, unsafe for a
// cost downgrade). Keep the exact degrade lane, converge only to a ranked cheaper
// lane, and fail closed when no non-stronger permitted target can be proven.
function applyDegradeCaps(
  lane: string,
  outcome: ReturnType<typeof evaluatePolicies>,
): string | null {
  const capped = applyCaps(lane, outcome);
  if (capped === null || capped === lane) return capped;
  const candidateRank = LANE_RANK[lane];
  const cappedRank = LANE_RANK[capped];
  return candidateRank !== undefined && cappedRank !== undefined && cappedRank <= candidateRank
    ? capped
    : null;
}

async function maybeApplySignalFeedback(args: {
  selectedLane: string;
  classification: Classification;
  policyOutcome: ReturnType<typeof evaluatePolicies>;
  lanes: LanesConfig;
  keyCaps: RouteOptions["keyCaps"];
  feedback: RoutingSignalFeedbackDeps | undefined;
}): Promise<SignalFeedbackAdjustment | null> {
  const { feedback, classification, selectedLane, lanes, policyOutcome, keyCaps } = args;
  if (feedback?.enabled !== true) return null;
  // Never let production feedback override deterministic terminal paths or
  // operator/client hard constraints.
  if (classification.decided_by === "default" || classification.decided_by === "fallback") {
    return null;
  }
  if (policyOutcome.use_lane !== null) return null;
  if (keyCaps?.degradeLane !== undefined && keyCaps.degradeLane !== null) return null;

  const thresholds = signalThresholds(feedback);
  const candidates = strongerRankedLanes(selectedLane, lanes).filter((candidate) =>
    candidateAllowedByCaps(candidate, lanes, policyOutcome, keyCaps),
  );
  if (candidates.length === 0) return null;

  try {
    const current = await feedback.getSignal(classification.task_type, selectedLane);
    if (current === null || !isDegradedSignal(current, thresholds)) return null;

    for (const candidateLane of candidates) {
      const candidate = await feedback.getSignal(classification.task_type, candidateLane);
      if (candidate === null) continue;
      if (!isHealthyPromotion(candidate, current, thresholds)) continue;
      return {
        lane: candidateLane,
        explanation: {
          kind: "routing_signal_feedback",
          reason: "promoted degraded ranked lane to healthier stronger lane",
          task_type: classification.task_type,
          from_lane: selectedLane,
          to_lane: candidateLane,
          selected_signal: signalSummary(current),
          candidate_signal: signalSummary(candidate),
          thresholds: {
            min_samples: thresholds.minSamples,
            max_error_rate: thresholds.maxErrorRate,
            max_fallback_rate: thresholds.maxFallbackRate,
            min_success_rate_delta: thresholds.minSuccessRateDelta,
          },
        },
      };
    }
  } catch {
    // Fail-open: stale/missing/corrupt signal storage must not change or break a
    // request. The normal route.decision still records the unadjusted lane.
    return null;
  }
  return null;
}

// The classifier segment shared by ALL explicit-passthrough outcomes (model,
// lane, and their rejections). task_type:"passthrough" (NOT decided_by) is the
// disambiguator: explicit passthrough and the classifier-crash fail-open BOTH
// record decided_by:"default", so do not read decided_by to tell them apart —
// passthrough is uniquely identified by task_type/complexity:"passthrough"
// (crash fail-open uses task_type:"general", complexity:"medium").
function passthroughClassifier(): DecisionRecord["classifier"] {
  return {
    task_type: "passthrough",
    complexity: "passthrough",
    confidence: 1,
    decided_by: "default",
    // No Layer-1 rules ran on the passthrough path — null, not a measured 0.
    rules_confidence: null,
    eval_cache_hit: null,
    eval_model: null,
    eval_latency_ms: null,
    fallback_reason: null,
    constraints: {},
    explanation: [],
  };
}

function blockedModelMatcher(opts: RouteOptions): BlockedModelMatcher | null {
  return blockedModelMatcherForCaps(opts.keyCaps);
}

function filterBlockedModels(chain: string[], opts: RouteOptions): string[] {
  const blocked = blockedModelMatcher(opts);
  if (blocked === null) return chain;
  const filtered = chain.filter((alias) => !blocked.matches(alias));
  return filtered.length === chain.length ? chain : filtered;
}

function isDirectBlockedModel(req: InternalRequest, deps: RouteDeps, opts: RouteOptions): boolean {
  const model = req.requested_model;
  if (model.length === 0 || model === "auto") return false;
  if (Object.hasOwn(deps.lanes, model)) return false;
  return blockedModelMatcher(opts)?.matches(model) === true;
}

function noPermittedModelsRejection(args: {
  req: InternalRequest;
  selectedLane: string;
  classifier: DecisionRecord["classifier"];
  policy: DecisionRecord["policy"];
  forcedReasoningEffort: ReasoningEffort | null;
  evalUsd: number | null;
}): PlanRejection {
  return {
    reject: makeHelmError({
      error_class: "invalid_request",
      message: `all candidate models for lane "${args.selectedLane}" are blocked for this key`,
      trace_id: correlationTraceId(args.req),
    }),
    selectedLane: args.selectedLane,
    candidateChain: [],
    classifier: args.classifier,
    policy: args.policy,
    forcedReasoningEffort: args.forcedReasoningEffort,
    evalUsd: args.evalUsd,
  };
}

function noPermittedLanesRejection(args: {
  req: InternalRequest;
  selectedLane: string;
  classifier: DecisionRecord["classifier"];
  policy: DecisionRecord["policy"];
  forcedReasoningEffort: ReasoningEffort | null;
  evalUsd: number | null;
  message?: string;
}): PlanRejection {
  return {
    reject: makeHelmError({
      error_class: "invalid_request",
      message: args.message ?? "no lane is permitted by allowed_lanes restrictions",
      trace_id: correlationTraceId(args.req),
    }),
    selectedLane: args.selectedLane,
    candidateChain: [],
    classifier: args.classifier,
    policy: args.policy,
    forcedReasoningEffort: args.forcedReasoningEffort,
    evalUsd: args.evalUsd,
  };
}

function isExplicitRequestEligible(req: InternalRequest, opts: RouteOptions): boolean {
  return (
    opts.allowCustomModel === true &&
    req.requested_model.length > 0 &&
    req.requested_model !== "auto" &&
    (opts.keyCaps?.degradeLane === undefined || opts.keyCaps.degradeLane === null)
  );
}

function explicitLaneDecision(
  req: InternalRequest,
  deps: RouteDeps,
  opts: RouteOptions,
): PlanDecision | PlanRejection {
  const lane = req.requested_model;
  const allowed = opts.keyCaps?.allowedLanes;
  if (allowed != null && !allowed.includes(lane)) {
    return {
      reject: makeHelmError({
        error_class: "invalid_request",
        message: `lane "${lane}" is not permitted for this key (allowed_lanes)`,
        trace_id: correlationTraceId(req),
      }),
      selectedLane: lane,
    };
  }

  const policy = { matched_policy_id: null, reason: "explicit lane passthrough" };
  const chain = filterBlockedModels(expandChain(lane, deps.lanes), opts);
  if (chain.length === 0) {
    return noPermittedModelsRejection({
      req,
      selectedLane: lane,
      classifier: passthroughClassifier(),
      policy,
      forcedReasoningEffort: null,
      evalUsd: null,
    });
  }

  return {
    plan: { selected_lane: lane, candidate_chain: chain, explicit_model: null },
    classifier: passthroughClassifier(),
    policy,
    forcedReasoningEffort: null,
    evalUsd: null,
  };
}

function explicitModelDecision(model: string): PlanDecision {
  return {
    plan: { selected_lane: model, candidate_chain: [model], explicit_model: model },
    classifier: passthroughClassifier(),
    policy: { matched_policy_id: null, reason: "explicit model passthrough" },
    forcedReasoningEffort: null,
    evalUsd: null,
  };
}

// Compute the execution plan + the classifier/policy decision segments. Explicit
// passthrough short-circuits classify/policy/resolver entirely (docs/04: highest
// priority, gated by allow_custom_model).
async function plan(
  req: InternalRequest,
  deps: RouteDeps,
  opts: RouteOptions,
): Promise<PlanDecision | PlanRejection> {
  if (req.requested_model === JEV_DECISION_LANE) {
    return {
      reject: makeHelmError({
        error_class: "invalid_request",
        message: "Use POST /v1/decisions for the jev-decision lane",
        trace_id: correlationTraceId(req),
      }),
      selectedLane: JEV_DECISION_LANE,
    };
  }
  if (isDirectBlockedModel(req, deps, opts)) {
    return {
      reject: makeHelmError({
        error_class: "invalid_request",
        message: `model "${req.requested_model}" is blocked for this key`,
        trace_id: correlationTraceId(req),
      }),
      selectedLane: req.requested_model,
      candidateChain: [],
      classifier: passthroughClassifier(),
      policy: { matched_policy_id: null, reason: "blocked model rejected" },
      forcedReasoningEffort: null,
      evalUsd: null,
    };
  }

  const previousResponseId = req.provider_raw?.previous_response_id;
  const statefulAlias = req.metadata.stateful_provider_alias;
  if (deps.isExplicitOnlyModel?.(req.requested_model)) {
    if (
      !isExplicitRequestEligible(req, opts) ||
      Object.hasOwn(deps.lanes, req.requested_model) ||
      deps.isKnownModel?.(req.requested_model) === false ||
      (previousResponseId && statefulAlias && statefulAlias !== req.requested_model)
    ) {
      return {
        reject: makeHelmError({
          error_class: "invalid_request",
          message: "Requested model requires permitted direct access and cannot be substituted",
          trace_id: correlationTraceId(req),
        }),
        selectedLane: req.requested_model,
      };
    }
    return explicitModelDecision(req.requested_model);
  }
  if (
    req.protocol === "openai_responses" &&
    typeof previousResponseId === "string" &&
    previousResponseId.length > 0 &&
    typeof statefulAlias === "string" &&
    statefulAlias.length > 0
  ) {
    const statefulLane = req.metadata.stateful_lane ?? null;
    const allowed = opts.keyCaps?.allowedLanes;
    const explicitStatefulModel =
      opts.allowCustomModel === true &&
      statefulLane === statefulAlias &&
      !Object.hasOwn(deps.lanes, statefulLane);
    if (
      allowed != null &&
      !explicitStatefulModel &&
      (statefulLane === null || !allowed.includes(statefulLane))
    ) {
      return noPermittedLanesRejection({
        req,
        selectedLane: statefulLane ?? statefulAlias,
        classifier: passthroughClassifier(),
        policy: { matched_policy_id: null, reason: "stateful continuation rejected" },
        forcedReasoningEffort: null,
        evalUsd: null,
      });
    }
    const degradeLane = opts.keyCaps?.degradeLane;
    if (degradeLane != null && statefulLane !== degradeLane) {
      return noPermittedLanesRejection({
        req,
        selectedLane: statefulLane ?? statefulAlias,
        classifier: passthroughClassifier(),
        policy: { matched_policy_id: null, reason: "stateful continuation rejected" },
        forcedReasoningEffort: null,
        evalUsd: null,
        message: `stateful continuation cannot move to required degrade lane "${degradeLane}"`,
      });
    }
    if (filterBlockedModels([statefulAlias], opts).length === 0) {
      return noPermittedModelsRejection({
        req,
        selectedLane: statefulLane ?? statefulAlias,
        classifier: passthroughClassifier(),
        policy: { matched_policy_id: null, reason: "stateful continuation rejected" },
        forcedReasoningEffort: null,
        evalUsd: null,
      });
    }
    return {
      plan: {
        selected_lane: statefulLane ?? statefulAlias,
        candidate_chain: [statefulAlias],
        explicit_model: statefulAlias,
      },
      classifier: passthroughClassifier(),
      policy: { matched_policy_id: null, reason: "stateful Responses continuation" },
      forcedReasoningEffort: null,
      evalUsd: null,
    };
  }

  // 0pre) IMAGE-GENERATION models are ALWAYS model-pinned to their exact alias —
  //    for ANY key, regardless of allow_custom_model, and AHEAD of the alias-glob
  //    shim (§0a) and classification (§2). An image model has no "auto"/classify
  //    semantics: the client names it exactly (like POST /v1/images/generations).
  //    Pinning routes it to its native provider where native passthrough preserves
  //    the image output (responseModalities → inlineData), instead of a
  //    `gemini-*flash*` glob swallowing it onto a text lane. Telemetry uses the
  //    `image` lane label (mirrors the images route). SUPPRESSED while over-budget
  //    degrading (docs/06) — an image request still cannot dodge the forced degrade
  //    lane — so it falls through to the degrade path below.
  if (
    deps.isImageModel?.(req.requested_model) === true &&
    (opts.keyCaps?.degradeLane === undefined || opts.keyCaps.degradeLane === null)
  ) {
    return {
      plan: {
        selected_lane: "image",
        candidate_chain: [req.requested_model],
        explicit_model: req.requested_model,
      },
      classifier: passthroughClassifier(),
      policy: { matched_policy_id: null, reason: "image generation (model-pinned)" },
      forcedReasoningEffort: null,
      evalUsd: null,
    };
  }

  // 0a) Exact configured names are authoritative. A concrete lane or deployment-known
  //     model must never be swallowed by a broad compatibility glob such as
  //     `claude-*` or `gpt-*`. Exact lanes keep their full fallback semantics and
  //     loud allowed_lanes rejection; exact models remain single-candidate passthrough.
  //     Both are suppressed while over-budget degrading, just like before.
  const explicitEligible = isExplicitRequestEligible(req, opts);
  // A key's explicit lane grant is sufficient to select that lane without the
  // custom-model capability or a potentially paid classification call. Other
  // model input keeps the existing classified behavior for non-custom keys.
  const allowedLaneRequested =
    opts.keyCaps?.allowedLanes?.includes(req.requested_model) === true &&
    (opts.keyCaps.degradeLane === undefined || opts.keyCaps.degradeLane === null);
  if ((explicitEligible || allowedLaneRequested) && hasLane(deps.lanes, req.requested_model)) {
    return explicitLaneDecision(req, deps, opts);
  }
  // A provider prefix can make even an unlisted model look directly routable.
  // A configured compatibility route keeps the original ID for per-key blocks and audit.
  const compatTarget = resolveLegacyClaudeAlias(req.requested_model, deps.modelAliases);
  const exactModelKnown =
    explicitEligible && compatTarget === null
      ? deps.isKnownModel?.(req.requested_model)
      : undefined;
  if (exactModelKnown === true) {
    return explicitModelDecision(req.requested_model);
  }

  // 0b) Virtual model-alias resolution (docs/04 compatibility shim). Only after
  //     exact lanes/models have had priority, an operator map rewrites an inbound
  //     vendor model id (e.g. Claude Code's "claude-opus-4-8") onto a LANE name
  //     or the "auto" sentinel. Boot-validated to a lane or "auto".
  const aliasTarget = compatTarget ?? resolveModelAlias(req.requested_model, deps.modelAliases);
  const aliasToAuto = aliasTarget === "auto";

  // 0c) Alias -> LANE: a CAP-BOUNDED lane selection, GATED on allow_custom_model.
  //     Honoring a pinned vendor id is a custom-model capability: a key WITHOUT
  //     allow_custom_model routes EVERYTHING through classification (auto) — its
  //     model field, even a known vendor id, is ignored (it falls through to Step 2;
  //     never a 400). For an allow_custom_model key the operator map rewrites the
  //     vendor id onto a lane, but unlike explicit passthrough it does NOT bypass the
  //     routing brain's caps: policy caps AND the key's allowed_lanes both SILENTLY
  //     clamp the lane, just like classified routing — so even a custom-model key
  //     cannot use an alias to escape a cap. The original req.requested_model is
  //     preserved for the DecisionRecord. Suppressed while over-budget degrading
  //     (fall through to the forced degrade lane) and for an alias to "auto"
  //     (handled by classification below).
  if (
    opts.allowCustomModel === true &&
    aliasTarget !== null &&
    !aliasToAuto &&
    Object.hasOwn(deps.lanes, aliasTarget) &&
    (opts.keyCaps?.degradeLane === undefined || opts.keyCaps.degradeLane === null)
  ) {
    const outcome = evaluatePolicies(aliasPolicyContext(), deps.policies);
    const lane = applyCaps(aliasTarget, {
      ...outcome,
      allowed_lanes: intersectAllowedLanes(outcome.allowed_lanes, opts.keyCaps?.allowedLanes),
    });
    const basePolicy = {
      matched_policy_id: outcome.matched_policy_id,
      reason: `model alias "${req.requested_model}" -> lane "${aliasTarget}"`,
    };
    if (lane === null) {
      return noPermittedLanesRejection({
        req,
        selectedLane: aliasTarget,
        classifier: passthroughClassifier(),
        policy: basePolicy,
        forcedReasoningEffort: outcome.reasoning_effort,
        evalUsd: null,
      });
    }
    const clamped = lane !== aliasTarget;
    const chain = filterBlockedModels(
      promoteRequestedModel(expandChain(lane, deps.lanes), req.requested_model),
      opts,
    );
    const policy = clamped
      ? { ...basePolicy, reason: `${basePolicy.reason} (capped to "${lane}")` }
      : basePolicy;
    if (chain.length === 0) {
      return noPermittedModelsRejection({
        req,
        selectedLane: lane,
        classifier: passthroughClassifier(),
        policy,
        forcedReasoningEffort: outcome.reasoning_effort,
        evalUsd: null,
      });
    }
    return {
      plan: {
        selected_lane: lane,
        candidate_chain: chain,
        explicit_model: null,
      },
      classifier: passthroughClassifier(),
      policy,
      forcedReasoningEffort: outcome.reasoning_effort,
      evalUsd: null,
    };
  }

  // 1) Legacy/unchecked explicit MODEL passthrough. Exact lanes and deployment-known
  //    models already returned before alias resolution. This remaining branch either
  //    rejects a deployment-unknown model or preserves headless callers that do not
  //    provide isKnownModel.
  //    `auto` is the canonical "let the router decide" sentinel and must NEVER be
  //    treated as an explicit model, even for an allow_custom_model key — otherwise
  //    it short-circuits classify/lane-resolve and gets sent upstream as the literal
  //    model "auto" (the llm-router #391 regression). Fall through to classify.
  //    An alias that resolved to "auto" likewise must classify, never passthrough
  //    the original vendor id — so it is excluded here too.
  //    A key that is OVER its usage budget and set to `degrade` (opts.keyCaps.
  //    degradeLane is populated for this request) must NOT be able to bypass the
  //    downgrade by naming an expensive explicit model OR lane — so suppress
  //    passthrough while degrading and fall through to the forced degrade lane
  //    below (docs/06).
  if (explicitEligible && !aliasToAuto) {
    const model = req.requested_model;
    // Strict validation when the deployment wired isKnownModel: an unknown name
    // is a client error (invalid_request), NEVER a silent Phase-0 fall-through.
    if (deps.isKnownModel !== undefined) {
      return {
        reject: makeHelmError({
          error_class: "invalid_request",
          message: `unknown model or lane "${model}"`,
          trace_id: correlationTraceId(req),
        }),
        selectedLane: model,
      };
    }
    return explicitModelDecision(model);
  }

  // 2) Classify (fail-open) → policy → lane-resolver (+caps).
  const cls = await classifySafe(req, deps.classify);
  const outcome = evaluatePolicies(policyContext(cls), deps.policies);
  const laneDecision = resolveLane({
    classification: forResolver(cls),
    policy: {
      matched_policy_id: outcome.matched_policy_id,
      use_lane: outcome.use_lane,
      reason: outcome.reason,
    },
    lanes: deps.lanes,
    defaultLane: deps.defaultLane,
  });
  const baseClassifier: DecisionRecord["classifier"] = {
    task_type: cls.task_type,
    complexity: cls.complexity,
    confidence: cls.confidence,
    decided_by: cls.decided_by,
    rules_confidence: cls.rules_confidence ?? null,
    eval_cache_hit: cls.eval_cache_hit ?? null,
    eval_model: cls.eval_model ?? null,
    eval_latency_ms: cls.eval_latency_ms ?? null,
    fallback_reason: cls.fallback_reason ?? null,
    constraints: cls.constraints as Record<string, unknown>,
    explanation: cls.explanation,
  };
  const policy = { matched_policy_id: outcome.matched_policy_id, reason: outcome.reason };
  // Policy and per-key lane caps are independent restrictions. Compute their
  // actual intersection once: sequential clamping can let the later cap undo the
  // earlier one. null means unconstrained; [] means deny every lane.
  const allowedLanes = intersectAllowedLanes(outcome.allowed_lanes, opts.keyCaps?.allowedLanes);
  //
  // Over-budget degrade (docs/06): when `degradeLane` is set for this request, FORCE
  // the request onto it (a forced selection, not a rank ceiling) so it works for any
  // target lane — ranked OR a task lane — which a rank-based ceiling would silently
  // ignore. The effective policy/key whitelist may keep that lane or move to a
  // provably cheaper ranked lane, but it must never turn a cost downgrade into an
  // upgrade; a stronger-only whitelist fails closed before provider execution.
  const degradeLane = opts.keyCaps?.degradeLane ?? null;
  const baseLane = degradeLane ?? laneDecision.selected_lane;
  const effectiveOutcome = { ...outcome, allowed_lanes: allowedLanes };
  const initialCappedLane =
    degradeLane === null
      ? applyCaps(baseLane, effectiveOutcome)
      : applyDegradeCaps(baseLane, effectiveOutcome);
  if (initialCappedLane === null) {
    return noPermittedLanesRejection({
      req,
      selectedLane: baseLane,
      classifier: baseClassifier,
      policy,
      forcedReasoningEffort: outcome.reasoning_effort,
      evalUsd: cls.eval_usd ?? null,
      ...(degradeLane === null
        ? {}
        : {
            message: `no permitted lane is at or below degrade lane "${degradeLane}"`,
          }),
    });
  }
  let cappedLane = initialCappedLane;
  const signalAdjustment = await maybeApplySignalFeedback({
    selectedLane: cappedLane,
    classification: cls,
    policyOutcome: outcome,
    lanes: deps.lanes,
    keyCaps: opts.keyCaps,
    feedback: deps.signalFeedback,
  });
  if (signalAdjustment !== null) cappedLane = signalAdjustment.lane;
  // Promotion honors the client's named model — but NOT when the routing brain
  // deliberately overrode that choice: an alias→auto rewrite (operator said
  // "classify, ignore the pinned id") or an over-budget degrade (docs/06: the
  // downgrade must not be bypassable by naming the expensive model — the lane's
  // expanded fallback can transitively include it; mirrors the passthrough
  // suppression in steps 0a/1). In those cases the request behaves as auto, so
  // pass no requested model and keep the degrade/classified lane's declared order.
  const honorRequestedModel = !aliasToAuto && opts.keyCaps?.degradeLane == null;
  const chain = filterBlockedModels(
    promoteRequestedModel(
      expandChain(cappedLane, deps.lanes),
      honorRequestedModel ? req.requested_model : "",
    ),
    opts,
  );
  const explanation =
    signalAdjustment === null
      ? cls.explanation
      : [...cls.explanation, signalAdjustment.explanation];

  const classifier: DecisionRecord["classifier"] = { ...baseClassifier, explanation };

  if (chain.length === 0) {
    return noPermittedModelsRejection({
      req,
      selectedLane: cappedLane,
      classifier,
      policy,
      forcedReasoningEffort: outcome.reasoning_effort,
      evalUsd: cls.eval_usd ?? null,
    });
  }

  return {
    plan: { selected_lane: cappedLane, candidate_chain: chain, explicit_model: null },
    classifier,
    policy,
    forcedReasoningEffort: outcome.reasoning_effort,
    evalUsd: cls.eval_usd ?? null,
  };
}

export async function routeRequest(
  req: InternalRequest,
  deps: RouteDeps,
  opts: RouteOptions = {},
): Promise<ExecutionResult> {
  // Capture client intent before policy/lane routing can overwrite the mutable
  // InternalRequest. This metadata is body-free and remains available when full
  // payload capture is disabled.
  const requestedReasoningEffort = req.reasoning_effort ?? null;
  const planned = await plan(req, deps, opts);

  // Rejected before execution (unknown model, lane not permitted, or every
  // candidate blocked for this key): no provider was attempted, but the rejection
  // is still a routing decision — log a complete error record so it shows up in
  // the Debug UI like any other terminal error.
  if (isRejection(planned)) {
    const decision: DecisionRecord = {
      request_id: req.request_id,
      trace_id: correlationTraceId(req),
      requested_model: req.requested_model,
      requested_reasoning_effort: requestedReasoningEffort,
      reasoning_effort: req.reasoning_effort ?? null,
      protocol: req.protocol,
      key_prefix: opts.keyPrefix ?? null,
      classifier: planned.classifier ?? passthroughClassifier(),
      policy: planned.policy ?? {
        matched_policy_id: null,
        reason: "explicit passthrough rejected",
      },
      lane: { selected_lane: planned.selectedLane, candidate_chain: planned.candidateChain ?? [] },
      provider_attempts: [],
      final: {
        model_alias: null,
        provider_model: null,
        status: "error",
        error_reason: planned.reject.error_class,
      },
      latency_total_ms: 0,
      fallback_count: 0,
      cost_breakdown: {
        eval_usd: planned.evalUsd ?? null,
        completion_usd: null,
        total_usd: planned.evalUsd ?? null,
      },
      // Stamped by the GATEWAY after inject ran (memory is a middleware) — the
      // routing core always emits null.
      memory: null,
      // Token counts come from the served usage tail (gateway-stamped) — null here.
      usage: null,
      stream_outcome: null,
      // Served-stream generation window is gateway-timed/stamped — null here.
      generation_ms: null,
      // Concrete subscription account is gateway-stamped after execution.
      serving_account: null,
    };
    deps.log(decision);
    return {
      decision,
      final: { status: "error" },
      body: null,
      stream: null,
      error: planned.reject,
    };
  }

  const { plan: execPlan, classifier, policy, forcedReasoningEffort, evalUsd } = planned;

  // Policy/Lane-FORCED reasoning effort (config-as-code): when the matched policy
  // or selected lane pins `reasoning_effort`, overwrite the request so the CLIENT
  // value cannot win. Policy wins over lane; `none` is a real override. The
  // translated path forwards `req.reasoning_effort` (stripInternal); the flag tells
  // execute's native-passthrough path to rewrite the verbatim body's reasoning field
  // (without it, passthrough stays byte-verbatim). No policy/lane pin leaves today's
  // request-driven behavior untouched.
  const forcedReasoning =
    forcedReasoningEffort ?? deps.lanes[execPlan.selected_lane]?.reasoning_effort;
  if (forcedReasoning !== undefined) {
    req.reasoning_effort = forcedReasoning;
    req.reasoning_effort_forced = true;
  }

  if (
    execPlan.explicit_model === null &&
    deps.lanes[execPlan.selected_lane]?.shared_account_priority
  ) {
    const members = new Set(lanePriorityMembers(execPlan.selected_lane, deps.lanes));
    execPlan.shared_priority_members = execPlan.candidate_chain.filter((alias) =>
      members.has(alias),
    );
  }
  const outcome = await deps.execute(execPlan, req);

  const finalRecord: DecisionRecord["final"] =
    outcome.final.status === "ok"
      ? {
          model_alias: outcome.final.alias,
          provider_model: outcome.final.providerModel,
          status: "ok",
          error_reason: null,
        }
      : {
          model_alias: null,
          provider_model: null,
          status: "error",
          error_reason: outcome.final.error.error_class,
        };

  // completion_usd = Σ served attempts' cost; null (not 0) when none measured so
  // "unknown" stays distinct from "free". eval_usd is the Layer-2 self-cost.
  const completionUsd = outcome.attempts.reduce<number | null>((acc, a) => {
    if (a.cost_usd === null) return acc;
    return (acc ?? 0) + a.cost_usd;
  }, null);
  const totalUsd =
    evalUsd === null && completionUsd === null ? null : (evalUsd ?? 0) + (completionUsd ?? 0);
  // EXECUTION-stage fallback count (principle 5): non-skipped attempts beyond the
  // first, clamped ≥0. Skipped candidates (capability filter / circuit-open) are
  // not swaps and never counted.
  const servedAttempts = outcome.attempts.filter((a) => !a.skipped).length;

  // Lift the SERVING attempt's Codex installation id to the top level for the request
  // detail header. Prefer the attempt that actually landed; fall back to the last
  // attempt that recorded one so a fully failed request still names the id it used.
  // Per-attempt ledgers remain the complete record — this is a convenience view.
  const installationIdOf = (a: (typeof outcome.attempts)[number]): string | undefined =>
    a.request_mutations?.codex_installation_id ?? a.passthrough_mutations?.codex_installation_id;
  const servedInstallationId =
    outcome.attempts
      .filter((a) => !a.skipped && a.status === "ok")
      .map(installationIdOf)
      .at(-1) ??
    outcome.attempts
      .filter((a) => !a.skipped)
      .map(installationIdOf)
      .filter(Boolean)
      .at(-1);

  const decision: DecisionRecord = {
    request_id: req.request_id,
    trace_id: correlationTraceId(req),
    requested_model: req.requested_model,
    requested_reasoning_effort: requestedReasoningEffort,
    reasoning_effort: req.reasoning_effort ?? null,
    protocol: req.protocol,
    key_prefix: opts.keyPrefix ?? null,
    classifier,
    policy,
    lane: { selected_lane: execPlan.selected_lane, candidate_chain: execPlan.candidate_chain },
    provider_attempts: outcome.attempts,
    ...(servedInstallationId !== undefined ? { codex_installation_id: servedInstallationId } : {}),
    final: finalRecord,
    latency_total_ms: outcome.attempts.reduce((acc, a) => acc + a.latency_ms, 0),
    fallback_count: Math.max(0, servedAttempts - 1),
    cost_breakdown: {
      eval_usd: evalUsd,
      completion_usd: completionUsd,
      total_usd: totalUsd,
    },
    // Stamped by the GATEWAY after inject ran (memory is a middleware) — the
    // routing core always emits null.
    memory: null,
    // Token counts come from the served usage tail (gateway-stamped) — null here.
    usage: null,
    stream_outcome: null,
    // Served-stream generation window is gateway-timed/stamped — null here.
    generation_ms: null,
    // Concrete subscription account is gateway-stamped after execution.
    serving_account: null,
  };

  deps.log(decision);

  if (outcome.final.status === "ok") {
    return {
      decision,
      final: { status: "ok", alias: outcome.final.alias },
      body: outcome.body,
      stream: outcome.stream,
      error: null,
      // Forward the verbatim-native-response marker so the presentation surface
      // can bypass response translation (issue #217).
      nativePassthrough: outcome.nativePassthrough,
      // Forward the exact body sent upstream so the gateway can capture it into the
      // payload table (what the model actually received, post inject + translation).
      upstreamRequest: outcome.upstreamRequest,
      responseMetadata: outcome.responseMetadata,
      responsesToolTranslation: outcome.responsesToolTranslation,
    };
  }
  return {
    decision,
    final: { status: "error" },
    body: null,
    stream: null,
    error: outcome.final.error,
  };
}
