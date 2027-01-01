import {
  type ApiKeyRecord,
  anthropicClientUserAgent,
  anthropicPlatform,
  type BudgetCaps,
  type DecisionRecord,
  extractBillingHeaderIdentity,
  type RateLimitProbe,
  type RateLimitResult,
  UpstreamError,
} from "@helm/core";
import type { ResponsesToolTranslationCapture } from "@helm/shared";
import { effectiveMemoryProjectId } from "@helm/shared";
import type { Context, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppEnv } from "../app.js";
import { clientPolicyRejection } from "../middleware/client-policy.js";
import { type ConcurrencyGatePort, concurrencyReleaseGuard } from "../middleware/concurrency.js";
import { estimateRequestTokens } from "../middleware/estimate-tokens.js";
import { requestSignal, requestTimedOut } from "../middleware/limits.js";
import {
  createStreamErrorObserver,
  markStartedStreamCancellation,
  markStartedStreamError,
  requestCancellationReason,
} from "../request-cancellation.js";
import {
  type BodyMemoryAdmission,
  memoryAdmissionReleaseGuard,
  RequestAdmissionError,
  readAdmittedRequestBody,
} from "../runtime/memory-admission.js";
import { type ServingAccount, stampServingAccount } from "../runtime/serving-account.js";
import { clientErrorMessage } from "./client-error.js";
import {
  atEventBoundary,
  createStreamAbort,
  HEARTBEAT_COMMENT,
  onceAsync,
  withHeartbeat,
} from "./heartbeat.js";
import { type MemoryKeyDefaults, resolveMemoryScope } from "./memory-scope.js";
import { PipelineError } from "./messages-pipeline.js";
import { nativeCarrierFromParsedBody } from "./native-carrier.js";
import {
  captureEnabled,
  createSseCapture,
  type RecordServedDeps,
  recordServed,
  sessionCaptureEnabled,
  withRequestContentMode,
  withSseCaptureRelease,
} from "./payload-capture.js";
import { resolveSessionCapture, stampSessionCapture } from "./session-capture.js";
import { isUpstreamTimeout } from "./stream-error.js";

// POST /v1/messages — Anthropic Messages inbound, translated to IR, routed, and
// translated back to the Anthropic wire shape (docs/02 §API Gateway, docs/05).
//
// This file is PURE HTTP ↔ IR glue (CLAUDE.md principle 1): it owns ONLY the
// HTTP adaptation — parse the body, drive auth, hand the native request to the
// injected Anthropic transformer, run the framework-agnostic routing pipeline,
// then serialize the result back (c.json for non-stream, streamSSE for stream).
// NO classify / route / translate logic lives here; every business step is an
// injected dependency so the route stays a thin, testable seam. Wiring order is
// a hard contract aligned with docs/02: auth → translate(out) → route →
// translate(back).

// ── Injected dependency contract ────────────────────────────────────────────

/** Minimal resolved identity the pipeline needs. A superset (caps/role) may be
 *  attached by the concrete resolver; the route treats it as opaque. */
export interface MessagesIdentity {
  keyId: string;
  accountId: string;
  /** Per-key caps resolved from the ApiKeyRecord. `rateLimit` carries the key's
   *  own RPM/TPM override (null = inherit the system default) so this self-auth
   *  path enforces per-key limits, mirroring the OpenAI chat middleware. */
  caps?: {
    rateLimit?: { rpm: number | null; tpm: number | null };
    /** Per-key max in-flight requests (issue #93). null/absent = unlimited. */
    concurrencyLimit?: number | null;
    /** Case-insensitive exact/glob model ids denied across direct requests and lane/fallback routes. */
    blockedModels?: string[] | null;
    clientPolicy?: ApiKeyRecord["client_policy"];
    /** Enables explicit model/lane selection instead of the default lane abstraction. */
    allowCustomModel?: boolean;
    /** Optional whitelist for explicitly selected lanes. */
    allowedLanes?: string[] | null;
    /** Per-key cap for client-requested Fast mode passthrough. Account-level Fast
     *  mode can still be forced by subscription account settings. */
    allowFastMode?: boolean;
    /** Per-key usage budgets (docs/06), read by the pipeline's budget gate/settle.
     *  Absent = no budgets on this face. */
    budget?: BudgetCaps;
    /** Per-key memory defaults (issue #97), read by the route's memory scope
     *  resolver; absent = memory off unless headers say otherwise. */
    memory?: MemoryKeyDefaults;
    /** Per-key request-content override; null/absent inherits the system mode. */
    requestContentMode?: "none" | "payload" | "session" | null;
    /** Per-key reasoning-effort ceiling (cost control); null/absent = no cap. */
    maxReasoningEffort?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | null;
    [k: string]: unknown;
  };
  [k: string]: unknown;
}

/** Map a stored ApiKeyRecord to the per-key caps the self-auth faces attach to a
 *  MessagesIdentity. SINGLE source of truth for /v1/chat, /v1/messages and
 *  /v1/responses — previously three inline copies in server.ts, which drifted:
 *  `maxReasoningEffort` was added to the DB + clamp but never to the copies, so the
 *  per-key ceiling silently no-op'd on every route. Any new cap goes here once. */
export function capsFromRecord(record: ApiKeyRecord): NonNullable<MessagesIdentity["caps"]> {
  return {
    allowedLanes: record.allowed_lanes,
    allowCustomModel: record.allow_custom_model,
    blockedModels: record.blocked_models,
    clientPolicy: record.client_policy,
    allowFastMode: record.allow_fast_mode,
    rateLimit: { rpm: record.rate_limit_rpm, tpm: record.rate_limit_tpm },
    concurrencyLimit: record.concurrency_limit,
    budget: {
      requests: record.budget_requests,
      tokens: record.budget_tokens,
      spendUsd: record.budget_spend_usd,
      windowSeconds: record.budget_window_seconds,
      weeklyAnchor: record.budget_weekly_anchor,
      admittedAtMs: Date.now(),
      behavior: record.over_budget_behavior,
      degradeLane: record.degrade_lane,
    },
    // null project => isolate by the key's own id; explicit value SHARES a pool
    // across keys (effectiveMemoryProjectId). Mirrors middleware/auth.ts.
    memory: {
      mode: record.memory_mode,
      projectId: effectiveMemoryProjectId(record),
      threadSource: record.memory_thread_source,
    },
    requestContentMode: record.request_content_mode,
    maxReasoningEffort: record.max_reasoning_effort,
  };
}

/** One Anthropic SSE event already serialized to the wire's event/data pair. */
export interface AnthropicSSEFrame {
  event: string;
  data: string;
}

/** The Anthropic-shaped error envelope plus the HTTP status to send it with.
 *  Error translation is protocol logic (docs/05) — it is injected, never hand-
 *  assembled in the route. */
export interface AnthropicErrorOut {
  status: number;
  body: unknown;
}

/** A structured internal error the route can hand to the error translator. */
export interface RouteError {
  error_class: string;
  message: string;
  trace_id: string;
}

/** Outcome of one routing run. Stream vs non-stream is decided by the caller via
 *  the IR's `stream` flag; the route consumes exactly one of the two accessors. */
export interface PipelineRunResult {
  /** The live DecisionRecord for this run (docs/07). Exposed so the three pipeline
   *  faces can record telemetry AFTER consumption — the SAME object the pipeline
   *  mutates in place (backfillCompletionCost during the stream finally), so once
   *  the stream/collect has drained it carries the final cost. Present even on a
   *  routing failure (final.status === "error"), so a failed face still records. */
  readonly decision: DecisionRecord;
  /** Structured routing failure available before committing streaming headers. */
  readonly routingFailure?: Error | null;
  /** Native protocol passthrough (#217): true when the routing core forwarded the
   *  request untranslated and `collect()` returns the upstream's VERBATIM native
   *  response. The route reads this to BYPASS transformResponseOut and hand the
   *  native body back byte-for-byte. Absent/false → today's translate path. */
  readonly nativePassthrough?: boolean;
  /** The EXACT serialized wire body forwarded upstream for the served attempt (post
   *  memory-inject + protocol-translation, captured at the provider's HTTP boundary).
   *  Each face writes it verbatim into the captured payload so the admin sees what the
   *  model actually received. Null/absent on a routing failure (no served attempt). */
  readonly upstreamRequest?: string | null;
  readonly servingAccount?: ServingAccount | null;
  /** Safe request-scoped upstream response metadata for protocol-native clients. */
  readonly responseMetadata?: Readonly<Record<string, string>>;
  readonly responsesToolTranslation?: ResponsesToolTranslationCapture;
  /** Drain the full (non-stream) result into ONE IR response object. */
  collect(): Promise<unknown>;
  /** The outbound-protocol event stream: one object per wire event. For Anthropic
   *  each carries a `type` (the SSE event name); for Gemini each is a full snapshot
   *  GenerateContentResponse (no `type`). The route serializes them per protocol. */
  streamIR(): AsyncIterable<Record<string, unknown>>;
}

/** Per-key rate limiter (core, framework-agnostic). Same instance the OpenAI
 *  chat middleware uses; injected here so the self-authenticating Anthropic route
 *  meters the resolved key AFTER auth (closing the rate-limit bypass on
 *  /v1/messages). Optional — omitted = no metering (the limiter itself no-ops
 *  when rate limiting is disabled). */
export interface MessagesRateLimiterPort {
  check(probe: RateLimitProbe): Promise<RateLimitResult>;
}

export interface MessagesRouteDeps {
  /** Machine-derived request-body budget shared by every AI ingress surface. */
  memoryAdmission?: BodyMemoryAdmission;
  rateLimiter?: MessagesRateLimiterPort;
  /** Per-key concurrency overflow queue (issue #93). The SAME process-wide gate
   *  the chat middleware uses, so a key's in-flight count spans every surface.
   *  Optional — omitted = no gating (the gate also no-ops while disabled). */
  concurrencyGate?: ConcurrencyGatePort;
  /** Telemetry + payload recorder (the /admin/requests fix). Optional so existing
   *  tests that omit it record nothing; when wired, every served request (success
   *  OR failure, stream OR non-stream) writes a telemetry row. */
  record?: RecordServedDeps;
  /** null rejects a stale discovery id. Other model ids pass through unchanged. */
  resolveClaudeLane?: (model: string, identity: MessagesIdentity) => string | null;
  /** Optional provider-backed Anthropic token counter. Missing/failing counter
   *  falls back to a deterministic local estimate, so helper failures never
   *  affect normal generation. */
  countTokens?(
    body: Record<string, unknown>,
    identity: MessagesIdentity,
    signal: AbortSignal,
    platform?: ReturnType<typeof anthropicPlatform>,
    clientUserAgent?: string,
  ): Promise<Record<string, unknown>>;
  auth: {
    /** Resolve the request credential to an identity, or null when invalid.
     *  Mandatory auth: a null result short-circuits to a 401 (no anonymous
     *  passthrough — startup enforces a key). */
    resolve(credential: string | null): Promise<MessagesIdentity | null>;
  };
  transformers: {
    anthropic: {
      /** Native Anthropic request → IR (inbound Protocol Adapter). */
      transformRequestOut(native: unknown): IRLike | Promise<IRLike>;
      /** IR response → native Anthropic response (outbound Protocol Adapter). */
      transformResponseOut(
        ir: unknown,
        options?: { toolNames: readonly string[]; toolCallXmlRecoveryEnabled: boolean },
      ): unknown | Promise<unknown>;
      /** ONE IR stream event → ONE Anthropic SSE frame (state-machine mapped). */
      transformStreamOut(event: Record<string, unknown>): AnthropicSSEFrame;
      /** Structured internal error → Anthropic error envelope + status. */
      transformErrorOut(err: RouteError): AnthropicErrorOut;
    };
  };
  pipeline: {
    /** Run the routing pipeline on the IR for this identity. `signal` carries the
     *  client-disconnect so the executor can treat an abort as a non-provider
     *  fault (does not trip the circuit breaker). */
    run(ir: IRLike, identity: MessagesIdentity, signal: AbortSignal): Promise<PipelineRunResult>;
  };
  /** SSE keep-alive cadence (ms) for streaming responses; read fresh per request from
   *  runtime.sse_heartbeat_ms. Optional — absent/0 = no heartbeat. Inter-chunk only. */
  sseHeartbeatMs?: () => number;
  /** Live rollback switch for literal <invoke> recovery. Defaults ON when omitted. */
  toolCallXmlRecoveryEnabled?: () => boolean;
}

// The route treats the IR as an opaque bag with the two fields it must read
// (`stream` to branch, `metadata` to stamp trace_id). It never inspects the rest.
interface IRLike {
  stream?: boolean;
  metadata?: Record<string, unknown>;
  [k: string]: unknown;
}

function declaredToolNames(ir: IRLike): string[] {
  if (!Array.isArray(ir.tools)) return [];
  const names: string[] = [];
  for (const tool of ir.tools) {
    if (tool === null || typeof tool !== "object" || Array.isArray(tool)) continue;
    const record = tool as Record<string, unknown>;
    if (record.type !== "function") continue;
    const fn = record.function;
    if (fn === null || typeof fn !== "object" || Array.isArray(fn)) continue;
    const name = (fn as Record<string, unknown>).name;
    if (typeof name === "string" && name.length > 0) names.push(name);
  }
  return names;
}

// Extract the plaintext credential from x-api-key (Anthropic SDK default) or the
// Authorization: Bearer header. Case-sensitive: never trim/lowercase a key.
function extractCredential(apiKey: string | undefined, auth: string | undefined): string | null {
  if (apiKey) return apiKey;
  if (auth) {
    const m = /^Bearer\s+(.+)$/.exec(auth);
    if (m?.[1]) return m[1];
  }
  return null;
}

function estimateAnthropicInputTokens(value: unknown): number {
  const seen = new WeakSet<object>();
  const collect = (v: unknown): string => {
    if (typeof v === "string") return v;
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    if (v === null || v === undefined) return "";
    if (Array.isArray(v)) return v.map(collect).join("\n");
    if (typeof v === "object") {
      if (seen.has(v)) return "";
      seen.add(v);
      return Object.values(v as Record<string, unknown>)
        .map(collect)
        .join("\n");
    }
    return "";
  };
  const obj = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const text = [obj.system, obj.messages, obj.tools, obj.tool_choice]
    .map(collect)
    .filter((s) => s.length > 0)
    .join("\n");
  return Math.max(1, Math.ceil(Buffer.byteLength(text, "utf8") / 4));
}

export function registerMessagesRoute(app: Hono<AppEnv>, deps: MessagesRouteDeps): void {
  const { anthropic } = deps.transformers;

  // Map a structured internal error → Anthropic envelope + status, then send it.
  const sendError = (c: Context<AppEnv>, err: RouteError): Response => {
    const out = anthropic.transformErrorOut(err);
    return c.json(out.body as Record<string, unknown>, out.status as ContentfulStatusCode);
  };
  const sendAdmissionError = (c: Context<AppEnv>, error: RequestAdmissionError): Response => {
    c.header("retry-after", "1");
    const out = anthropic.transformErrorOut({
      error_class: "lane_unavailable",
      message: error.message,
      trace_id: c.get("trace_id"),
    });
    return c.json(out.body as Record<string, unknown>, error.status as ContentfulStatusCode);
  };

  // Frees an unclaimed concurrency lease on every exit path (the handler below
  // acquires AFTER its self-auth, so the slot cannot be taken by middleware).
  app.use("/v1/messages", concurrencyReleaseGuard());
  app.use("/v1/messages", memoryAdmissionReleaseGuard());
  app.use("/v1/messages/count_tokens", memoryAdmissionReleaseGuard());

  const resolveIdentity = async (c: Context<AppEnv>): Promise<MessagesIdentity | null> => {
    const credential = extractCredential(c.req.header("x-api-key"), c.req.header("Authorization"));
    return deps.auth.resolve(credential);
  };

  app.post("/api/event_logging/batch", async (c) => {
    const traceId = c.get("trace_id");
    const identity = await resolveIdentity(c);
    if (identity === null) {
      return sendError(c, {
        error_class: "auth_error",
        message: "missing or invalid API key",
        trace_id: traceId,
      });
    }
    const denied = clientPolicyRejection(c, identity, "anthropic");
    if (denied) return denied;

    return c.json({ status: "ok" });
  });

  app.post("/v1/messages/count_tokens", async (c) => {
    const traceId = c.get("trace_id");
    const identity = await resolveIdentity(c);
    if (identity === null) {
      return sendError(c, {
        error_class: "auth_error",
        message: "missing or invalid API key",
        trace_id: traceId,
      });
    }
    const denied = clientPolicyRejection(c, identity, "anthropic");
    if (denied) return denied;

    let native: unknown;
    let requestBodyMaterialized: (() => void) | undefined;
    try {
      const admitted =
        deps.memoryAdmission === undefined
          ? null
          : await readAdmittedRequestBody(c.req.raw, deps.memoryAdmission);
      const requestJson = admitted?.text ?? (await c.req.text());
      if (admitted !== null) {
        c.set("requestMemoryRelease", admitted.release);
        requestBodyMaterialized = admitted.materialized;
      }
      native = JSON.parse(requestJson);
    } catch (error) {
      if (error instanceof RequestAdmissionError) return sendAdmissionError(c, error);
      return sendError(c, {
        error_class: "invalid_request",
        message: "malformed JSON request body",
        trace_id: traceId,
      });
    }
    const obj = native && typeof native === "object" ? (native as Record<string, unknown>) : null;
    if (obj === null || typeof obj.model !== "string" || obj.model.length === 0) {
      return sendError(c, {
        error_class: "invalid_request",
        message: "model parameter is required",
        trace_id: traceId,
      });
    }
    if (!Array.isArray(obj.messages) || obj.messages.length === 0) {
      return sendError(c, {
        error_class: "invalid_request",
        message: "messages parameter is required",
        trace_id: traceId,
      });
    }
    requestBodyMaterialized?.();
    if (deps.countTokens !== undefined) {
      try {
        const platform = anthropicPlatform(
          c.req.header("x-stainless-os"),
          c.req.header("x-stainless-arch"),
        );
        return c.json(
          await deps.countTokens(
            obj,
            identity,
            requestSignal(c),
            platform,
            anthropicClientUserAgent(c.req.header("user-agent")),
          ),
        );
      } catch (error) {
        const status = error instanceof UpstreamError ? error.upstreamStatus : null;
        if (status !== null && status >= 400 && status < 500 && ![404, 405, 429].includes(status)) {
          return c.json(
            {
              type: "error",
              error: {
                type:
                  status === 401
                    ? "authentication_error"
                    : status === 403
                      ? "permission_error"
                      : status === 404
                        ? "not_found_error"
                        : "invalid_request_error",
                message: (error as UpstreamError).message,
              },
            },
            status as ContentfulStatusCode,
          );
        }
        // Missing/unsupported counters (404/405), throttling and outages retain
        // the estimate; request/authentication/permission errors above stay errors.
      }
    }
    return c.json({ input_tokens: estimateAnthropicInputTokens(native), estimated: true });
  });

  app.post("/v1/messages", async (c) => {
    const traceId = c.get("trace_id");
    const requestId = c.get("request_id");

    // 1) Auth FIRST (docs/02 pipeline: Auth precedes the Protocol Adapter). A
    //    missing/invalid key never reaches the translator or the pipeline.
    const identity = await resolveIdentity(c);
    if (identity === null) {
      return sendError(c, {
        error_class: "auth_error",
        message: "missing or invalid API key",
        trace_id: traceId,
      });
    }
    const denied = clientPolicyRejection(c, identity, "anthropic");
    if (denied) return denied;

    const captureRecord =
      deps.record === undefined
        ? undefined
        : withRequestContentMode(deps.record, identity.caps?.requestContentMode);

    // 1b) Rate limit AFTER auth (needs the resolved key_id) and BEFORE translate/
    //     route (cut off cost before classification/eval). Mirrors the OpenAI chat
    //     middleware but emits the ANTHROPIC envelope. No-op when the limiter
    //     reports limit 0 (disabled / both dimensions unlimited). A store failure
    //     in check() propagates (fail-CLOSED) → onError, never an unmetered pass.
    if (deps.rateLimiter !== undefined) {
      const rl = await deps.rateLimiter.check({
        keyId: identity.keyId,
        // Same Content-Length/4 estimate the chat middleware uses, so per-key TPM
        // is actually metered here (not the old hard-coded 0 that left TPM open).
        estimatedTokens: estimateRequestTokens(c),
        now: Date.now(),
        // Per-key override carried by the resolver (null dims inherit the default).
        override: identity.caps?.rateLimit
          ? { rpm: identity.caps.rateLimit.rpm, tpm: identity.caps.rateLimit.tpm }
          : undefined,
      });
      if (!(rl.allowed && rl.limit === 0)) {
        c.header("x-ratelimit-limit", String(rl.limit));
        c.header("x-ratelimit-remaining", String(rl.remaining));
        c.header("x-ratelimit-reset", String(rl.resetSeconds));
        if (!rl.allowed) {
          c.header("retry-after", String(rl.retryAfterSeconds));
          return sendError(c, {
            error_class: "rate_limited",
            message: `rate limit exceeded (${rl.limitedBy})`,
            trace_id: traceId,
          });
        }
      }
    }

    // 1c) Concurrency overflow queue (issue #93) AFTER rate-limit: a queued
    //     request WAITS for a slot instead of an instant 429; queue-full / wait
    //     timeout → 429 in the Anthropic envelope. The release is parked on the
    //     context so concurrencyReleaseGuard frees it on every non-stream exit
    //     path; the stream branch claims it and releases at true stream end.
    if (deps.concurrencyGate !== undefined) {
      const acquired = await deps.concurrencyGate.acquire({
        keyId: identity.keyId,
        limit: identity.caps?.concurrencyLimit ?? null,
        signal: requestSignal(c),
      });
      if (!acquired.ok) {
        if (acquired.reason === "unavailable") {
          return sendError(c, {
            error_class: "lane_unavailable",
            message: "concurrency lease unavailable",
            trace_id: traceId,
          });
        }
        c.header("retry-after", String(acquired.retryAfterSeconds));
        return sendError(c, {
          error_class: "rate_limited",
          message:
            acquired.reason === "queue_full"
              ? "concurrency queue is full"
              : "timed out waiting for a concurrency slot",
          trace_id: traceId,
        });
      }
      c.set(
        "concurrency_signal",
        AbortSignal.any([requestSignal(c), acquired.signal ?? requestSignal(c)]),
      );
      c.set("concurrencyRelease", acquired.release);
    }

    // 2) Protocol Adapter (inbound): native Anthropic → IR, then stamp trace_id
    //    so it propagates through the whole pipeline (CLAUDE.md / docs/02). A
    //    malformed JSON body is a CLIENT error → 400 invalid_request (docs/07,
    //    principle 2 fail-closed), raised after auth but before translate/route so
    //    it never 5xx's as an upstream fault.
    let requestJson = "";
    let native: unknown;
    let requestBodyMaterialized: (() => void) | undefined;
    try {
      const admitted =
        deps.memoryAdmission === undefined
          ? null
          : await readAdmittedRequestBody(c.req.raw, deps.memoryAdmission);
      requestJson = admitted?.text ?? (await c.req.text());
      if (admitted !== null) {
        c.set("requestMemoryRelease", admitted.release);
        requestBodyMaterialized = admitted.materialized;
      }
      native = JSON.parse(requestJson);
    } catch (error) {
      if (error instanceof RequestAdmissionError) return sendAdmissionError(c, error);
      return sendError(c, {
        error_class: "invalid_request",
        message: "malformed JSON request body",
        trace_id: traceId,
      });
    }
    const sessionCaptureScope = {
      accountId: identity.accountId,
      apiKeyId: identity.keyId,
    };
    const sessionCapture = resolveSessionCapture(
      (name) => c.req.header(name),
      native,
      sessionCaptureScope,
    );
    // The REAL Anthropic transformer Zod-validates and THROWS on a structurally
    // invalid body (e.g. {messages:[]}). Wrap it so that throw becomes a 400 in the
    // ANTHROPIC envelope here, instead of escaping to onError → an OpenAI-shaped
    // 502 (principle 2 fail-closed; mirrors how responses.ts guards its transform).
    let ir: IRLike;
    try {
      ir = await anthropic.transformRequestOut(native);
    } catch (err) {
      const detail = err instanceof Error ? err.message : "invalid Anthropic request";
      return sendError(c, { error_class: "invalid_request", message: detail, trace_id: traceId });
    }
    if (deps.resolveClaudeLane && typeof ir.model === "string") {
      const model = deps.resolveClaudeLane(ir.model, identity);
      if (model === null)
        return sendError(c, {
          error_class: "invalid_request",
          message: "Claude Code lane is unavailable for this key",
          trace_id: traceId,
        });
      ir.model = model;
    }
    ir.metadata = { ...(ir.metadata ?? {}), request_id: requestId, trace_id: traceId };

    // Capture the real CLI's billing identity (version + entrypoint) from the native
    // system[0] block BEFORE transformRequestOut stripped it, and stamp it onto the IR
    // metadata bag (core never parses HTTP — principle 1; this reads the already-parsed
    // body). The native-Anthropic subscription executor re-emits the client's own
    // version with a cache-stable cch instead of a pinned spoof (anti-ban). Null/absent
    // for non-CLI traffic → the executor uses its baked fallback version.
    const clientBilling = extractBillingHeaderIdentity(
      (native as { system?: unknown } | null)?.system,
    );
    if (clientBilling !== null) ir.metadata.client_billing_header = clientBilling;

    // Map the `x-session-key` request header into the conversation-dimension key
    // session momentum keys off (metadata.conversation_id) — only when the IR did
    // not already carry one. Without this the momentum store is keyed null and
    // never fires in production. The session id is opaque (not a credential): it
    // rides the metadata bag and is never logged here.
    if (ir.metadata.conversation_id == null) {
      const sessionKey = c.req.header("x-session-key");
      if (sessionKey !== undefined && sessionKey.length > 0) {
        ir.metadata.conversation_id = sessionKey;
      }
    }

    // Memory scope (docs/08 Phase 1): parse the four memory headers at this HTTP
    // boundary and stamp them onto the IR metadata bag (mirrors conversation_id),
    // so the framework-agnostic pipeline can read the scope off ir.metadata
    // without ever touching HTTP (CLAUDE.md principle 1). Absent/illegal headers
    // → off + null (default-safe). The ids are opaque (not credentials) and are
    // never logged here.
    const nativeMetaBag =
      native && typeof native === "object" && (native as Record<string, unknown>).metadata
        ? ((native as Record<string, unknown>).metadata as Record<string, unknown>)
        : null;
    const sig = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
    const memoryScope = resolveMemoryScope((name) => c.req.header(name), identity.accountId, {
      defaults: identity.caps?.memory,
      signals: {
        metadataThreadId: sig(nativeMetaBag?.thread_id) ?? sig(nativeMetaBag?.conversation_id),
        // Anthropic body metadata.user_id — the session-stable hash Claude Code
        // and OpenClaw already send (issue #97 fallback chain).
        metadataUserId: sig(nativeMetaBag?.user_id),
      },
    });
    ir.metadata.thread_id = memoryScope.threadId;
    ir.metadata.resource_id = memoryScope.resourceId;
    ir.metadata.project_id = memoryScope.projectId;
    ir.metadata.memory_mode = memoryScope.mode;
    ir.metadata.memory_thread_source = memoryScope.threadSource;

    // Native protocol passthrough carrier (#217). Stamp the parsed inbound body onto the
    // IR metadata bag (same HTTP→core hand-off as client_billing_header above). It is
    // byte-faithful here: arbitrary client text is not a protocol compatibility shim. NEVER
    // logged. Covers BOTH stream and non-stream (Phase 2 added streaming passthrough):
    // the native streaming body already carries stream:true, so the same body is the
    // carrier — the guard + executor decide whether to actually forward it.
    const nativeCarrier = nativeCarrierFromParsedBody({
      protocol: "anthropic_messages",
      native,
      rawBody: requestJson,
      headers: c.req.raw.headers,
    });
    if (nativeCarrier !== null) {
      ir.metadata.native_request = nativeCarrier;
    }
    requestBodyMaterialized?.();

    // 3) Routing pipeline (framework-agnostic core). The per-request abort signal
    //    rides along so a client disconnect is a non-provider fault, not a breaker
    //    trip (CLAUDE.md / docs/02). Auxiliary failures (classify/eval/cache) are
    //    already fail-open inside core — the route surfaces whatever it returns.
    //    `run` itself throws a PipelineError(invalid_request) for an empty request
    //    (no placeholder synthesis) — map it to a 400 in the Anthropic envelope.
    const streamAbort = createStreamAbort(requestSignal(c));
    let result: PipelineRunResult;
    try {
      result = await deps.pipeline.run(ir, identity, streamAbort.signal);
    } catch (err) {
      if (err instanceof PipelineError) {
        return sendError(c, {
          error_class: err.error_class,
          message: err.message,
          trace_id: traceId,
        });
      }
      throw err;
    }
    stampSessionCapture(result.decision, sessionCapture, sessionCaptureScope);

    // Capture the verbatim request/response bodies only when capture_payloads is ON
    // (the telemetry row is always written regardless). Gating the buffering here
    // stops long/concurrent streams from accumulating the full body when capture is
    // off (review P2).
    const captureBodies = captureRecord !== undefined && captureEnabled(captureRecord);
    const captureSessionResponse =
      captureRecord !== undefined && sessionCaptureEnabled(captureRecord);

    // Only the last attempted upstream can advise the client on a failed run.
    // Never copy arbitrary diagnostic headers or a previous candidate's hints.
    let retryAdvice = false;
    if (result.routingFailure) {
      const last = result.decision.provider_attempts.findLast((attempt) => !attempt.skipped);
      if (last?.target_provider_protocol === "anthropic_messages") {
        const headers = last.error_detail?.provider_headers;
        const retry = headers?.["x-should-retry"];
        const wait = headers?.["retry-after"];
        if (retry === "false" || retry === "true") {
          c.header("x-should-retry", retry);
          retryAdvice = true;
        }
        if (wait && /^\d+$/.test(wait) && Number.isSafeInteger(Number(wait))) {
          c.header("retry-after", wait);
          retryAdvice = true;
        }
      }
    }
    // A known failure with retry advice needs an HTTP error before SSE starts.
    // collect() reports the same routing failure and records the failed request.
    if (ir.stream === true && !retryAdvice) {
      // Claim the concurrency lease (issue #93): the guard middleware fires as
      // soon as this Response is returned, but the slot must stay held until
      // the stream body fully drains — release in the stream's own finally.
      const releaseConcurrency = c.get("concurrencyRelease");
      c.set("concurrencyRelease", undefined);
      const releaseRequestMemory = c.get("requestMemoryRelease");
      c.set("requestMemoryRelease", undefined);
      const observeError = createStreamErrorObserver(result.decision, "anthropic_messages");
      return streamSSE(c, async (sse) => {
        const releaseConcurrencyOnce = onceAsync(releaseConcurrency);
        const releaseRequestMemoryOnce = onceAsync(releaseRequestMemory);
        let releaseCaptureOnAbort = () => {};
        sse.onAbort(() => {
          streamAbort.abort();
          void releaseConcurrencyOnce().catch(() => {});
          void releaseRequestMemoryOnce().catch(() => {});
          releaseCaptureOnAbort();
        });
        // Accumulate the serialized wire frames so the served response body can be
        // captured (verbatim) alongside the telemetry row in the finally below.
        const captured = captureBodies ? createSseCapture(true) : null;
        releaseCaptureOnAbort = () => captured?.release();
        // Translate path: every IR event is mapped by the transformer's explicit
        // state machine; we NEVER forward a raw upstream chunk through the
        // convertOpenAIStreamToAnthropic machine blind (CLAUDE.md principle 8). The
        // transformer already guards start-before-delta and idempotent close.
        // Native passthrough path (#217 Phase 2): the pipeline already split the
        // upstream Anthropic SSE into VERBATIM {event,data} frames (the data payload
        // is the exact upstream JSON string) — forward them directly, BYPASSING
        // transformStreamOut so the bytes reach the client byte-for-byte. The state
        // machine (the #221/#222 bug source) is ELIMINATED on this path, not replaced.
        // Capture stays native on both ends; an upstream error mid-passthrough still
        // surfaces the Anthropic terminal error frame below (catch is unchanged).
        // SSE keep-alive: emit a `:` comment during inter-chunk idle (wire-only, never
        // captured) so a proxy/client idle-timeout does not sever a long healthy stream.
        // Gated on an event boundary so it can never split a verbatim-relayed frame
        // (writeSSE frames are always whole; raw passthrough chunks may be partial).
        // 0 = disabled (today's behavior).
        const heartbeatMs = deps.sseHeartbeatMs?.() ?? 0;
        let lastWrite: string | null = null;
        try {
          for await (const item of withHeartbeat(result.streamIR(), {
            heartbeatMs,
            signal: streamAbort.signal,
          })) {
            if (item.type === "beat") {
              if (atEventBoundary(lastWrite)) await sse.write(HEARTBEAT_COMMENT);
              continue;
            }
            const event = item.value;
            const frame =
              result.nativePassthrough === true
                ? (event as { event: string; data: string; raw?: string })
                : { ...anthropic.transformStreamOut(event), raw: undefined };
            const raw = frame.raw;
            observeError(raw ?? `event: ${frame.event}\ndata: ${frame.data}\n\n`);
            captured?.push(raw ?? `event: ${frame.event}\ndata: ${frame.data}\n\n`);
            if (raw !== undefined) {
              await sse.write(raw);
              lastWrite = raw;
            } else {
              await sse.writeSSE({ event: frame.event, data: frame.data });
              lastWrite = "\n\n"; // writeSSE emits a complete frame — always a boundary
            }
          }
        } catch (err) {
          const cancellation = requestCancellationReason(streamAbort.signal, err);
          if (cancellation !== null) {
            markStartedStreamCancellation(result.decision, cancellation);
          } else {
            const errorClass =
              err instanceof PipelineError
                ? err.error_class
                : isUpstreamTimeout(err)
                  ? "timeout"
                  : "upstream_error";
            const re: RouteError =
              err instanceof PipelineError
                ? { error_class: err.error_class, message: err.message, trace_id: traceId }
                : {
                    // Preserve a mid-stream idle timeout instead of upstream_error.
                    error_class: errorClass,
                    message: isUpstreamTimeout(err) ? "upstream timed out" : "upstream error",
                    trace_id: traceId,
                  };
            markStartedStreamError(
              result.decision,
              errorClass,
              err instanceof PipelineError ? undefined : err,
            );
            re.message = clientErrorMessage(result.decision.final.error_detail, re.message);
            const out = anthropic.transformErrorOut(re);
            const data = JSON.stringify(out.body);
            captured?.push(`event: error\ndata: ${data}\n\n`);
            await sse.writeSSE({ event: "error", data });
          }
        } finally {
          await releaseConcurrencyOnce();
          try {
            await withSseCaptureRelease(captured, async () => {
              // Record AFTER releaseConcurrency (never extend the hold) and AFTER the
              // for-await loop ended so the pipeline's own streamIR finally (cost
              // backfill) already mutated result.decision. result.decision exists even
              // on a pre-stream failure, so a failed stream still records. Fail-open.
              if (captureRecord) {
                stampServingAccount(result.decision, result.servingAccount ?? null);
                if (captured?.limited()) {
                  c.get("logger").log("warn", "payload.capture_limited", { trace_id: traceId });
                }
                await recordServed(
                  captureRecord,
                  {
                    requestId,
                    accountId: identity.accountId,
                    apiKeyId: identity.keyId,
                    decision: result.decision,
                    requestJson,
                    responseJson: captured?.payloadValue() ?? null,
                    timedOut: requestTimedOut(c),
                    upstreamRequestJson: result.upstreamRequest ?? null,
                  },
                  (msg) => c.get("logger").log("warn", msg, { trace_id: traceId }),
                );
              }
            });
          } finally {
            await releaseRequestMemoryOnce();
          }
        }
      });
    }

    // Non-stream: collect() throws a PipelineError when routing failed (all
    // providers failed) — surface it as the Anthropic envelope instead of the
    // empty 200 a synthesized placeholder body would produce.
    let body: unknown;
    try {
      const collected = await result.collect();
      // Native protocol passthrough (#217): collect() already returned the upstream's
      // VERBATIM native response (it bypassed openAIBodyToIR). Skip transformResponseOut
      // so the native body reaches the client BYTE-FOR-BYTE; the translate path is
      // unchanged for every non-passthrough request.
      body =
        result.nativePassthrough === true
          ? collected
          : await anthropic.transformResponseOut(collected, {
              toolNames: declaredToolNames(ir),
              toolCallXmlRecoveryEnabled: deps.toolCallXmlRecoveryEnabled?.() ?? true,
            });
    } catch (err) {
      // Record the FAILED served request before surfacing the error (mirrors
      // chat.ts) so an all-providers-failed request still appears in
      // /admin/requests. responseJson null = no body. result.decision exists even
      // on failure. Fail-open inside recordServed.
      if (captureRecord) {
        stampServingAccount(result.decision, result.servingAccount ?? null);
        await recordServed(
          captureRecord,
          {
            requestId,
            accountId: identity.accountId,
            apiKeyId: identity.keyId,
            decision: result.decision,
            requestJson,
            responseJson: null,
            timedOut: requestTimedOut(c),
            upstreamRequestJson: result.upstreamRequest ?? null,
          },
          (msg) => c.get("logger").log("warn", msg, { trace_id: traceId }),
        );
      }
      if (err instanceof PipelineError) {
        return sendError(c, {
          error_class: err.error_class,
          message: err.message,
          trace_id: traceId,
        });
      }
      throw err;
    }
    // Record the served (non-stream) request: telemetry row (→ /admin/requests) +
    // verbatim request/response body. Mirrors chat.ts. Fail-open inside recordServed.
    if (captureRecord) {
      stampServingAccount(result.decision, result.servingAccount ?? null);
      await recordServed(
        captureRecord,
        {
          requestId,
          accountId: identity.accountId,
          apiKeyId: identity.keyId,
          decision: result.decision,
          requestJson,
          responseJson: captureBodies || captureSessionResponse ? JSON.stringify(body) : null,
          timedOut: requestTimedOut(c),
          upstreamRequestJson: result.upstreamRequest ?? null,
        },
        (msg) => c.get("logger").log("warn", msg, { trace_id: traceId }),
      );
    }
    return c.json(body as Record<string, unknown>);
  });
}
