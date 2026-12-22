import { type MemoryDecision, AccountSelectionTraceSchema, type AccountSelectionTrace } from '@helm/shared';
// Admin request-debug API client. The admin UI is a PURE consumer of the
// gateway's /admin/api/* HTTP surface — it imports NO core/gateway business logic
// and re-computes NO classification/routing/cost (CLAUDE.md Principle 1). It only renders
// the trail the backend already recorded.
//
// Real backend contract (apps/gateway/src/routes/admin/requests.ts):
//   GET /admin/api/requests        -> RequestSummary[]  (most recent first;
//                                     { request_id, trace_id, lane, status, cost })
//   GET /admin/api/requests/:request_id -> raw DecisionRecord (@helm/shared) | 404
//
// Since admin.requests-richfields the DecisionRecord records the real telemetry
// fields (key_prefix, latency_total_ms, fallback_count, cost_breakdown{eval/
// completion}); we map the recorded shape -> the docs/07 UI contract at this
// boundary, reading the real fields and only DERIVING/DEFAULTING for legacy
// (pre-enrichment) records — never fabricating data. See implementation-notes.md
// for the field map.
//
// CLAUDE.md Principle 5: classification fallback (`decided_by`) and execution fallback
// (`provider_attempts`/`fallback_count`) are SEPARATE — they are surfaced as
// distinct UI concepts here and never conflated.
// CLAUDE.md Principle 7: redaction — `key_prefix` is prefix-only (the recorded display
// prefix, e.g. helm_live_ab12, NEVER the plaintext key; '—' when absent);
// `payload_summary` is a summary placeholder, never the full private payload;
// `provider_raw` is redacted.
//
// EXCEPTION to the "imports NO core/gateway business logic" rule: the pure
// transcript-reconstruction function lives in @helm/shared (zero node deps). For very
// large Codex/Responses sessions the gateway refuses to rebuild the transcript
// server-side (reserving a whole response-work memory window -> session_recovery_limited);
// instead we stream the RAW revision rows and rebuild in the browser. Duplicating the
// reconstruction logic in admin would be worse than this single shared import.
import { restoreSessionRevisionJson, type SessionRevisionForRestore } from '@helm/shared';

// ── UI-facing contract (docs/07) ─────────────────────────────────────────────

export interface RequestListItem {
  // Helm-generated unique storage/ownership id. This is the only value used for
  // list keys, detail routes, payload lookup, and replay.
  request_id: string;
  // Client-facing correlation metadata. It may be reused by different requests.
  trace_id: string;
  ts: string; // timestamp
  // The internal api_key_id (keys-table UUID) this request authenticated with —
  // NOT key material (the plaintext key is only ever stored as a sha256 hash;
  // Principle 7). It is the same id that appears in the /keys/<id> URL, surfaced
  // here only so the list can offer "filter by this key". undefined on a legacy
  // row that predates the field → the key cell stays non-clickable.
  key_id?: string;
  key_prefix: string; // display prefix only — NEVER plaintext
  // Operator-assigned key NAME, resolved by the backend (api_key_id -> keystore).
  // null when the key is unnamed (or was since deleted) — the view then falls back
  // to key_prefix. Cosmetic label only, never key material (Principle 7).
  key_name: string | null;
  // Body-free session metadata recorded by the gateway. Null for legacy or
  // sessionless requests; never reconstructed from payload content.
  session: SessionView | null;
  user_id?: string;
  org_id?: string;
  requested_model: string | null;
  requested_reasoning_effort: string | null;
  reasoning_effort: string | null;
  task_type: string;
  complexity: string;
  decided_by: 'rules' | 'eval' | 'default' | 'fallback'; // decision layer (classification stage)
  lane: string;
  served_provider: string | null;
  serving_account: ServingAccountView | null;
  final_model: string | null;
  fallback_count: number; // execution fallback count (provider attempts - 1)
  status: 'ok' | 'error';
  // Delivery outcome is separate from the provider attempt result. A provider can
  // successfully emit bytes while the request later ends as a partial stream.
  stream_outcome: StreamOutcome;
  latency_ms: number;
  // null = NOT measured (no pricing / usage unknown — e.g. an unpriced model),
  // rendered as '—'. A number is a real cost. Crucially distinct from 0 so an
  // unmeasured request never looks like a free one (#6).
  cost_usd: number | null;
  // Exact UTF-8 byte length of the client request body. null for legacy rows.
  request_body_bytes: number | null;
  // Served-completion token counts (see TokenUsageView). Every leaf is null on a
  // legacy/un-stamped record → the cell renders '—'.
  usage: TokenUsageView;
  // True generation throughput (tokens/sec) = output ÷ generation window. null =
  // not measured (non-streaming, or a legacy record) → the cell renders '—'.
  tps: number | null;
  error_class?: string;
  // The client application the backend recognised (`claude_code`, `codex`, `curl`, ...).
  // `unknown` on a row recorded before the backend kept it; absent when the backend predates
  // the field. Telemetry only: it picks the client logo, never a rule.
  client_kind?: string | null;
}

// Per-request token accounting for the UI (mirrors the gateway's DecisionRecord
// `usage` block, derived for display). Every leaf is `number | null`, where null =
// "not measured" (no usage reported) — kept DISTINCT from a measured 0, exactly
// like the cost null-vs-0 convention (#6). `nonCached`/`total` are DERIVED for the
// view; the gateway is the single source of the raw counts (Principle 1 — we only
// render, never recompute the upstream figures).
export interface TokenUsageView {
  measurement: UsageMeasurement;
  input: number | null; // prompt_tokens (TOTAL input, includes cached)
  output: number | null; // completion_tokens
  cached: number | null; // cache-READ prompt tokens (served from cache)
  cacheCreation: number | null; // cache-WRITE prompt tokens (Anthropic prompt-cache writes)
  // input − cached (clamped ≥0) = input tokens NOT served from cache; null when
  // either side is unmeasured. Derived for the view, never billed.
  nonCached: number | null;
  total: number | null; // input + output when present; null when neither is measured
}

export type UsageMeasurement = 'reported' | 'estimated_partial' | 'unknown';
export type StreamOutcome =
  | 'completed'
  | 'incomplete'
  | 'failed'
  | 'client_aborted'
  | 'truncated'
  | null;

export interface ServingAccountView {
  kind?: 'api_key';
  label?: string | null;
  provider_id: string;
  account: string;
  selection?: AccountSelectionTrace;
}

export interface SessionView {
  ref: string;
  label: string;
  source: string;
}

// Complete credential-safe per-attempt upstream failure detail.
export interface AttemptErrorDetail {
  upstream_status: number | null; // real upstream HTTP status (e.g. 429); null for timeout/network
  message: string;
  provider_raw: unknown;
  provider_headers: Record<string, string> | null;
  cause: unknown;
  stack: string | null;
}

export interface ProviderAttempt {
  model: string;
  provider: string | null;
  provider_model: string | null;
  serving_account: ServingAccountView | null;
  outcome: 'success' | 'error' | 'timeout' | 'rate_limited' | 'circuit_open' | 'skipped';
  skip_reason?: string;
  latency_ms: number;
  error_class?: string;
  // Expandable upstream detail for a failed attempt — null when none recorded
  // (ok/skipped rows, or legacy records from before this was captured).
  error_detail: AttemptErrorDetail | null;
}

export interface RequestDetail {
  memory?:MemoryDecision|null;
  request_id: string;
  trace_id: string;
  ts: string;
  // Request identity/summary (same source as the list row) for the detail "Request
  // summary" card — so an operator can read/copy WHO called and WHAT was asked
  // without bouncing back to the list. key_prefix/key_name are prefix/name only,
  // never the plaintext key (Principle 7); null when the record carries none.
  key_prefix: string | null;
  key_name: string | null;
  // The recorded api_key_id (AdminRequestDetail.key_id) — the exact key to link to;
  // null when no key id was recorded. Never guessed from prefix or name.
  key_id: string | null;
  // Body-free session metadata (same as the list row) — the detail page links to the
  // session's requests. Null for legacy or sessionless requests.
  session: SessionView | null;
  requested_model: string | null; // what the client asked for
  // The protocol the request arrived on (openai_chat / anthropic_messages / openai_responses /
  // gemini); null when the record predates it.
  protocol?: string | null;
  reasoning_effort: string | null; // effective value after policy/lane overrides
  served_provider: string | null; // concrete provider that served the request
  serving_account: ServingAccountView | null; // final subscription account, if any
  // Accounts the request was sent to, in order — names the account(s) a failed request hit.
  account_trail: string[];
  final_model: string | null; // the served model alias (null = no provider served)
  lane: string; // selected lane ('' on a legacy record)
  status: 'ok' | 'error';
  stream_outcome: StreamOutcome;
  // Total wall-clock latency (Σ attempt latency, ms); null on a legacy record.
  latency_ms: number | null;
  // Exact client request body size; null on a legacy record.
  request_body_bytes: number | null;
  request_meta: Record<string, unknown>;
  payload_summary: string; // redacted summary — NOT the full payload
  classifier_output: {
    task_type: string;
    complexity: string;
    confidence: number;
    // Which stage produced the verdict above — so the UI can attribute it (a
    // decided_by==='eval' verdict is the EVAL model's output, not Layer-1 rules).
    decided_by: 'rules' | 'eval' | 'default' | 'fallback';
    // The LAYER-1 gate confidence. Differs from `confidence` when eval decided
    // (rules were uncertain → escalated; eval's verdict replaced the rules one).
    // Null on passthrough/legacy records.
    rules_confidence: number | null;
    matched_dimensions: string[];
    constraints: Record<string, boolean>;
  };
  eval_triggered: boolean;
  eval_cache_hit: boolean | null;
  // The internal small-model that ran Layer-2 eval (e.g. 'gpt-4o-mini'); null when
  // eval did not run. A model id, never a key (Principle 7).
  eval_model: string | null;
  // Layer-2 eval call latency (ms); null when eval did not run.
  eval_latency_ms: number | null;
  // WHY routing fell back when eval ran but failed open (e.g. 'eval_timeout');
  // null on rules/eval/default paths. Lets the UI explain the balanced fallback.
  eval_fallback_reason: string | null;
  matched_policy: string | null;
  // WHY routing picked this chain, verbatim from the record ('stateful Responses
  // continuation', 'explicit model passthrough', …). The only thing that explains a
  // deliberately pinned single-candidate chain; null on a legacy record.
  policy_reason: string | null;
  lane_candidates: string[]; // primary + fallback[]
  provider_attempts: ProviderAttempt[];
  response_meta: Record<string, unknown> | null;
  error: {
    error_class: string;
    upstream_status: number | null;
    message: string;
    provider_raw: unknown;
  } | null;
  cost_breakdown: {
    routing_usd: number;
    eval_usd: number | null;
    completion_usd: number | null;
    total_usd: number | null;
  };
  // Served-completion token accounting (see TokenUsageView). Every leaf is null on
  // a legacy/un-stamped record → the card renders '—'.
  usage: TokenUsageView;
  // True generation throughput (tokens/sec) = output ÷ generation window; null = not
  // measured (non-streaming / legacy) → '—'.
  tps: number | null;
  // The recognised client application (see RequestListItem.client_kind); drives the logo on
  // the routing stage. null/absent on an older backend or record.
  client_kind?: string | null;
  // Served-stream generation window (ms): first→last forwarded chunk. null for
  // non-streaming / legacy. Shown alongside TPS so the operator sees the denominator.
  generation_ms: number | null;
  // Client-perceived time-to-first-token (ms) for a streamed response; null for
  // non-streaming / legacy → '—'.
  ttfb_ms: number | null;
}

// ── Raw backend shapes (mirror @helm/shared DecisionRecord; admin must not import
//    @helm/core/@helm/shared, so we type just what we read) ────────────────────

interface RawAttempt {
  alias?: string;
  skipped?: boolean;
  skip_reason?: string | null;
  status?: string;
  error_class?: string | null;
  latency_ms?: number;
  cost_usd?: number | null;
  provider_name?: string | null;
  provider_model?: string | null;
  // Per-outbound-request audit; `account` names the pool account each send used.
  outbound_requests?: Array<{ account?: string | null }>;
  // Redacted upstream failure detail (admin-debug-error-detail). Null/absent on
  // ok/skipped rows and on legacy records.
  error_detail?: {
    upstream_status?: number | null;
    message?: string;
    provider_raw?: unknown;
    provider_headers?: Record<string, string> | null;
    cause?: unknown;
    stack?: string | null;
  } | null;
}

export interface RawDecisionRecord {
  memory?:MemoryDecision|null;
  request_id?: string;
  trace_id?: string;
  // Epoch ms the gateway recorded the request (store metadata flattened onto the
  // row by GET /admin/api/requests). Absent on legacy records → ts stays ''.
  created_at?: number;
  requested_model?: string;
  requested_reasoning_effort?: string | null;
  // Which client protocol the request arrived on (openai_chat / anthropic_messages /
  // openai_responses / gemini); null/absent on older records.
  protocol?: string | null;
  // Which client tool sent it (claude_code / codex / curl / … / unknown); absent on older records.
  client_kind?: string | null;
  reasoning_effort?: string | null;
  request_body_bytes?: number | null;
  request_content_mode?: 'none' | 'payload' | 'session';
  // Codex installation id sent upstream by the attempt that served this request.
  codex_installation_id?: string;
  // safety_identifier echoed back by the upstream response (absent when not echoed).
  safety_identifier?: string;
  // Display prefix only (helm_live_ab12) — the record NEVER carries the plaintext
  // key (Principle 7). Null/absent on legacy (pre-enrichment) records.
  key_prefix?: string | null;
  // The recorded api_key_id, surfaced per row by GET /admin/api/requests (the
  // redacted record itself omits it — Principle 7 — so the route adds it). The
  // internal key UUID, not key material; used by the SPA to filter by key.
  key_id?: string | null;
  // Operator-assigned key name, joined onto the row by GET /admin/api/requests
  // (api_key_id -> keystore). Absent/null when the key is unnamed or was deleted.
  key_name?: string | null;
  session?: {
    ref?: string | null;
    label?: string | null;
    source?: string | null;
  } | null;
  // Enriched telemetry (admin.requests-richfields): Σ attempt latency, execution
  // fallback count, and the eval/completion cost split. Absent on legacy records.
  latency_total_ms?: number;
  fallback_count?: number;
  cost_breakdown?: {
    eval_usd?: number | null;
    completion_usd?: number | null;
    total_usd?: number | null;
  };
  // Served-completion token accounting, stamped by the gateway after the usage
  // tail is parsed (TokenUsageSchema). Each leaf is null when not reported; the
  // whole block is null/absent on a legacy (pre-feature) record.
  usage?: {
    measurement?: string;
    prompt_tokens?: number | null;
    completion_tokens?: number | null;
    cached_tokens?: number | null;
    cache_creation_tokens?: number | null;
  } | null;
  stream_outcome?: string | null;
  // Served-stream generation window (ms): first→last forwarded chunk, gateway-timed.
  // null/absent for non-streaming responses and legacy records. The true-TPS
  // denominator — paired with usage.completion_tokens to derive tokens/sec.
  generation_ms?: number | null;
  classifier?: {
    task_type?: string;
    complexity?: string;
    confidence?: number;
    decided_by?: string;
    rules_confidence?: number | null;
    eval_cache_hit?: boolean | null;
    eval_model?: string | null;
    eval_latency_ms?: number | null;
    fallback_reason?: string | null;
    constraints?: Record<string, unknown>;
    explanation?: unknown[];
  };
  policy?: { matched_policy_id?: string | null; reason?: string };
  lane?: { selected_lane?: string; candidate_chain?: string[] };
  provider_attempts?: RawAttempt[];
  final?: {
    model_alias?: string | null;
    provider_model?: string | null;
    status?: string;
    error_reason?: string | null;
    error_detail?: {
      upstream_status?: number | null;
      message?: string;
      provider_raw?: unknown;
    } | null;
  };
  serving_account?: {
    kind?: 'api_key';
    label?: string | null;
    provider_id?: string | null;
    account?: string | null;
    selection?: unknown;
  } | null;
  // Every subscription account the request was sent to, in order (failed/rotated only).
  account_trail?: Array<{ provider_id?: string | null; account?: string | null }>;
}

const BASE = '/admin/api/requests';
const ENCODED_PAYLOAD_MEDIA_TYPE = 'application/vnd.helm.payload';
const PAYLOAD_BLOB_BASE = '/admin/api/payload-blobs';
const PAYLOAD_BLOB_REF = /^(?:(data:.*?;base64,))?helm-blob:sha256:([0-9a-f]{64})$/;

async function asJson<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let detail = '';
    try {
      detail = JSON.stringify(await res.json());
    } catch {
      // body not JSON; keep the status only
    }
    throw new Error(`requests api ${res.status}${detail ? `: ${detail}` : ''}`);
  }
  return (await res.json()) as T;
}

const DECIDED_BY = new Set(['rules', 'eval', 'default', 'fallback']);
function normalizeDecidedBy(v: unknown): RequestListItem['decided_by'] {
  return DECIDED_BY.has(v as string) ? (v as RequestListItem['decided_by']) : 'default';
}

function sumCost(attempts: RawAttempt[]): number {
  return attempts.reduce((acc, a) => acc + (typeof a.cost_usd === 'number' ? a.cost_usd : 0), 0);
}

// List-row cost: a real number when ANY signal carries it (a priced attempt or a
// recorded total), else null = "not measured" (rendered '—', never $0.0000). This
// is the UI side of #6: a streamed call now backfills a real cost, while a request
// against an unpriced model stays honestly unmeasured instead of looking free.
function listCost(raw: RawDecisionRecord, attempts: RawAttempt[]): number | null {
  if (attempts.some((a) => typeof a.cost_usd === 'number')) return sumCost(attempts);
  if (typeof raw.cost_breakdown?.total_usd === 'number') return raw.cost_breakdown.total_usd;
  return null;
}

function sumLatency(attempts: RawAttempt[]): number {
  return attempts.reduce(
    (acc, a) => acc + (typeof a.latency_ms === 'number' ? a.latency_ms : 0),
    0,
  );
}

// Execution-stage fallback count = real (non-skipped) attempts beyond the first.
// Distinct from classification `decided_by` (Principle 5).
function fallbackCount(attempts: RawAttempt[]): number {
  const tried = attempts.filter((a) => a.skipped !== true).length;
  return Math.max(0, tried - 1);
}

// Normalize the recorded error_detail -> the UI shape. Absent/null (ok, skipped,
// or legacy records) maps to null. The backend has already redacted the body
// (Principle 7); the UI only displays it, never recomputes.
function attemptErrorDetail(a: RawAttempt): AttemptErrorDetail | null {
  const d = a.error_detail;
  if (!d) return null;
  return {
    upstream_status: typeof d.upstream_status === 'number' ? d.upstream_status : null,
    message: typeof d.message === 'string' ? d.message : '',
    provider_raw: d.provider_raw ?? null,
    provider_headers: d.provider_headers ?? null,
    cause: d.cause ?? null,
    stack: typeof d.stack === 'string' ? d.stack : null,
  };
}

function attemptOutcome(a: RawAttempt): ProviderAttempt['outcome'] {
  if (a.skipped === true) return 'skipped';
  if (a.status === 'ok') return 'success';
  // The record models attempt status as ok|error; richer outcomes
  // (timeout/rate_limited/circuit_open) are carried in error_class when present.
  const ec = a.error_class ?? '';
  if (ec === 'timeout' || ec === 'rate_limited' || ec === 'circuit_open') {
    return ec as ProviderAttempt['outcome'];
  }
  return 'error';
}

function nonEmptyString(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function aliasPrefix(alias: string | null): string | null {
  if (!alias) return null;
  const slash = alias.indexOf('/');
  return slash > 0 ? alias.slice(0, slash) : null;
}

function normalizeServingAccount(raw: RawDecisionRecord): ServingAccountView | null {
  const providerId = nonEmptyString(raw.serving_account?.provider_id);
  const account = nonEmptyString(raw.serving_account?.account);
  const selection = AccountSelectionTraceSchema.safeParse(raw.serving_account?.selection);
  return providerId && account
    ? {
        provider_id: providerId,
        account,
        ...(raw.serving_account?.kind === 'api_key'
          ? { kind: 'api_key' as const, label: nonEmptyString(raw.serving_account.label) }
          : {}),
        ...(selection.success ? { selection: selection.data } : {}),
      }
    : null;
}

// The pool accounts one attempt was sent to (in order, consecutive repeats collapsed).
function attemptAccount(a: RawAttempt, provider: string | null): ServingAccountView | null {
  const accounts: string[] = [];
  for (const audit of a.outbound_requests ?? []) {
    const account = nonEmptyString(audit.account);
    if (account && accounts.at(-1) !== account) accounts.push(account);
  }
  return provider && accounts.length > 0
    ? { provider_id: provider, account: accounts.join(' → ') }
    : null;
}

function normalizeSession(raw: RawDecisionRecord): SessionView | null {
  const ref = nonEmptyString(raw.session?.ref);
  const label = nonEmptyString(raw.session?.label) ?? (ref ? `${ref.slice(0, 12)}…` : null);
  const source = nonEmptyString(raw.session?.source);
  return ref && label && source ? { ref, label, source } : null;
}

function successfulAttempt(raw: RawDecisionRecord, attempts: RawAttempt[]): RawAttempt | null {
  const finalAlias = nonEmptyString(raw.final?.model_alias);
  if (finalAlias) {
    const exact = attempts.find(
      (a) => a.status === 'ok' && a.skipped !== true && a.alias === finalAlias,
    );
    if (exact) return exact;
  }
  return attempts.find((a) => a.status === 'ok' && a.skipped !== true) ?? null;
}

function servedProvider(raw: RawDecisionRecord, attempts: RawAttempt[]): string | null {
  const attempt = successfulAttempt(raw, attempts);
  return (
    nonEmptyString(attempt?.provider_name) ??
    aliasPrefix(nonEmptyString(raw.final?.model_alias)) ??
    aliasPrefix(nonEmptyString(attempt?.alias))
  );
}

// Project the recorded `usage` block -> the UI token view. Reads only the four
// recorded counts (Principle 1 — never recomputes upstream figures); DERIVES
// `nonCached` (input − cached, clamped ≥0) and `total` (input + output) for the
// view. Each leaf is null = "not measured" (kept DISTINCT from a measured 0); a
// legacy/absent `usage` block yields all-null.
function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function requestBodyBytes(raw: RawDecisionRecord): number | null {
  const bytes = num(raw.request_body_bytes);
  return bytes !== null && bytes >= 0 ? bytes : null;
}

export function toUsage(raw: RawDecisionRecord): TokenUsageView {
  const u = raw.usage ?? undefined;
  const input = num(u?.prompt_tokens);
  const output = num(u?.completion_tokens);
  const cached = num(u?.cached_tokens);
  const cacheCreation = num(u?.cache_creation_tokens);
  // input − cached only when BOTH are measured (else "not measured", not a guess).
  const nonCached = input !== null && cached !== null ? Math.max(0, input - cached) : null;
  // Sum the parts that ARE measured; all-unmeasured stays null (never a fake 0).
  const total = input !== null || output !== null ? (input ?? 0) + (output ?? 0) : null;
  const measurement: UsageMeasurement =
    u === undefined
      ? 'unknown'
      : u.measurement === 'estimated_partial'
        ? 'estimated_partial'
        : 'reported';
  return { measurement, input, output, cached, cacheCreation, nonCached, total };
}

const STREAM_OUTCOMES = new Set<Exclude<StreamOutcome, null>>([
  'completed',
  'incomplete',
  'failed',
  'client_aborted',
  'truncated',
]);

function normalizeStreamOutcome(value: unknown): StreamOutcome {
  return STREAM_OUTCOMES.has(value as Exclude<StreamOutcome, null>)
    ? (value as Exclude<StreamOutcome, null>)
    : null;
}

// True generation TPS for one request: output tokens ÷ the served-stream generation
// window (seconds). DERIVED for the view (Principle 1 — never recomputes upstream
// figures, only divides two recorded values). null = "not measured" — non-streaming
// (no window) or a legacy record (no generation_ms / no completion count); a zero/
// negative window also yields null (no divide-by-zero), kept DISTINCT from a real 0.
export function computeTps(raw: RawDecisionRecord): number | null {
  const output = num(raw.usage?.completion_tokens);
  const generationMs = num(raw.generation_ms);
  if (output === null || generationMs === null || generationMs <= 0) return null;
  return output / (generationMs / 1000);
}

// Client-perceived time-to-first-token (ms) for a STREAMED response: since each
// attempt's latency is measured at the first-chunk peek and attempts run
// sequentially, the recorded latency_total_ms IS the wall-clock wait until the first
// token. Only meaningful when a generation window was measured (streaming); null for
// non-streaming / legacy → the detail renders '—'.
export function computeTtfbMs(raw: RawDecisionRecord): number | null {
  if (num(raw.generation_ms) === null) return null;
  return typeof raw.latency_total_ms === 'number' ? raw.latency_total_ms : null;
}

function requireRequestId(raw: RawDecisionRecord): string {
  if (typeof raw.request_id !== 'string' || raw.request_id.length === 0) {
    throw new Error('Decision record is missing request_id');
  }
  return raw.request_id;
}

// Project the raw DecisionRecord -> the list row (docs/07 list fields). Fields the
// record does not carry are derived or safely defaulted; NEVER fabricated.
export function toListItem(raw: RawDecisionRecord): RequestListItem {
  const requestId = requireRequestId(raw);
  const attempts = Array.isArray(raw.provider_attempts) ? raw.provider_attempts : [];
  const account = normalizeServingAccount(raw);
  const status: RequestListItem['status'] = raw.final?.status === 'error' ? 'error' : 'ok';
  const errorClass =
    status === 'error'
      ? (raw.final?.error_reason ??
        attempts.filter((a) => a.error_class)[0]?.error_class ??
        undefined)
      : undefined;
  return {
    request_id: requestId,
    trace_id: String(raw.trace_id ?? requestId),
    // Real recorded timestamp (epoch ms) surfaced by the list endpoint, kept as an
    // ISO string so the row is deterministic/sortable; the view formats it for
    // display. '' when the record carries none (legacy) — never fabricated.
    ts: typeof raw.created_at === 'number' ? new Date(raw.created_at).toISOString() : '',
    // The recorded api_key_id (internal UUID, not key material — Principle 7), for
    // "filter by this key". undefined on a legacy row → the key cell isn't clickable.
    key_id: typeof raw.key_id === 'string' && raw.key_id.length > 0 ? raw.key_id : undefined,
    // Real display prefix from the recorded auth identity — PREFIX ONLY, never the
    // plaintext key (Principle 7). '—' when the record carries none (legacy / unknown).
    key_prefix:
      typeof raw.key_prefix === 'string' && raw.key_prefix.length > 0 ? raw.key_prefix : '—',
    // The key's display NAME when the backend resolved one; null lets the view fall
    // back to the prefix (so an unnamed/deleted key still renders something).
    key_name: typeof raw.key_name === 'string' && raw.key_name.length > 0 ? raw.key_name : null,
    session: normalizeSession(raw),
    requested_model: raw.requested_model ?? null,
    requested_reasoning_effort: nonEmptyString(raw.requested_reasoning_effort),
    reasoning_effort: nonEmptyString(raw.reasoning_effort),
    task_type: raw.classifier?.task_type ?? '',
    complexity: raw.classifier?.complexity ?? '',
    decided_by: normalizeDecidedBy(raw.classifier?.decided_by),
    lane: raw.lane?.selected_lane ?? '',
    served_provider: servedProvider(raw, attempts),
    serving_account: account,
    final_model: raw.final?.model_alias ?? null,
    // Prefer the recorded value; fall back to deriving from attempts for legacy
    // records (Principle 5: execution-stage count, distinct from decided_by).
    fallback_count:
      typeof raw.fallback_count === 'number' ? raw.fallback_count : fallbackCount(attempts),
    status,
    stream_outcome: normalizeStreamOutcome(raw.stream_outcome),
    latency_ms:
      typeof raw.latency_total_ms === 'number' ? raw.latency_total_ms : sumLatency(attempts),
    cost_usd: listCost(raw, attempts),
    request_body_bytes: requestBodyBytes(raw),
    usage: toUsage(raw),
    // True throughput (output ÷ generation time); null → '—' for non-streaming/legacy.
    tps: computeTps(raw),
    error_class: errorClass ?? undefined,
    client_kind: nonEmptyString(raw.client_kind),
  };
}

// Project the recorded explanation entries -> displayable dimension labels.
// Entries are strings on simple records, but the rule engine's richer
// ExplanationEntry objects carry the label in `detail` — String(obj) would
// render "[object Object]", so extract the string or drop the entry.
function matchedDimensions(explanation: unknown): string[] {
  if (!Array.isArray(explanation)) return [];
  const out: string[] = [];
  for (const d of explanation) {
    if (typeof d === 'string') out.push(d);
    else if (d && typeof d === 'object' && typeof (d as { detail?: unknown }).detail === 'string')
      out.push((d as { detail: string }).detail);
  }
  return out;
}

// Project constraints (record<string, unknown> bitmap) -> a boolean view.
function normalizeConstraints(raw: Record<string, unknown> | undefined): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(raw ?? {})) out[k] = v === true;
  return out;
}

// Redacted, non-sensitive request metadata for the detail header. We DELIBERATELY
// expose only routing-relevant fields — never any private payload (Principle 7).
function buildRequestMeta(raw: RawDecisionRecord): Record<string, unknown> {
  return {
    requested_model: raw.requested_model ?? null,
    reasoning_effort: raw.reasoning_effort ?? null,
    policy_reason: raw.policy?.reason ?? null,
    ...(raw.request_content_mode ? { request_content_mode: raw.request_content_mode } : {}),
    // Codex-only: the installation id actually sent upstream. Opaque identifier, not
    // key material. Absent for every other provider, so the panel stays clean.
    ...(raw.codex_installation_id ? { codex_installation_id: raw.codex_installation_id } : {}),
  };
}

// Map the recorded cost split -> the docs/07 cost breakdown. eval self-cost stays
// SEPARATE from completion (Principle 5). null parts render as 0 (visible, not hidden);
// `completionFallback` is the summed attempt cost for legacy records that predate
// the recorded cost_breakdown.
function buildCostBreakdown(
  raw: RawDecisionRecord,
  completionFallback: number | null,
): RequestDetail['cost_breakdown'] {
  const cb = raw.cost_breakdown;
  // An explicit null is authoritative "unknown", not a free zero and not an
  // invitation to recompute. Only truly legacy records without the block use the
  // attempt-cost fallback.
  if (cb !== undefined) {
    return {
      routing_usd: 0,
      eval_usd: num(cb.eval_usd),
      completion_usd: num(cb.completion_usd),
      total_usd: num(cb.total_usd),
    };
  }
  // The backend does not bill a separate routing self-cost in the MVP.
  return {
    routing_usd: 0,
    eval_usd: null,
    completion_usd: completionFallback,
    total_usd: completionFallback,
  };
}

export function toDetail(raw: RawDecisionRecord): RequestDetail {
  const requestId = requireRequestId(raw);
  const attempts = Array.isArray(raw.provider_attempts) ? raw.provider_attempts : [];
  const completion = attempts.some((a) => typeof a.cost_usd === 'number')
    ? sumCost(attempts)
    : null;
  const status = raw.final?.status === 'error' ? 'error' : 'ok';
  const evalCacheHit = raw.classifier?.eval_cache_hit ?? null;
  const account = normalizeServingAccount(raw);
  return {
    memory:raw.memory??null,
    request_id: requestId,
    trace_id: String(raw.trace_id ?? requestId),
    // Same source as the list "Time" column (created_at, flattened by the detail
    // endpoint). Legacy records without it stay empty → header shows the
    // "time not recorded" placeholder rather than a fabricated time.
    ts: typeof raw.created_at === 'number' ? new Date(raw.created_at).toISOString() : '',
    // Identity/summary fields, mapped from the same recorded values as the list row
    // (Principle 1 — read, never recompute). PREFIX/NAME only, never plaintext
    // (Principle 7); null when the record carries none (legacy / unnamed / deleted).
    key_prefix:
      typeof raw.key_prefix === 'string' && raw.key_prefix.length > 0 ? raw.key_prefix : null,
    key_name: typeof raw.key_name === 'string' && raw.key_name.length > 0 ? raw.key_name : null,
    key_id: typeof raw.key_id === 'string' && raw.key_id.length > 0 ? raw.key_id : null,
    session: normalizeSession(raw),
    requested_model: raw.requested_model ?? null,
    protocol: nonEmptyString(raw.protocol),
    reasoning_effort: nonEmptyString(raw.reasoning_effort),
    served_provider: servedProvider(raw, attempts),
    serving_account: account,
    account_trail: (raw.account_trail ?? []).flatMap((entry) => {
      const name = nonEmptyString(entry.account);
      return name ? [name] : [];
    }),
    final_model: raw.final?.model_alias ?? null,
    lane: raw.lane?.selected_lane ?? '',
    status,
    stream_outcome: normalizeStreamOutcome(raw.stream_outcome),
    latency_ms: typeof raw.latency_total_ms === 'number' ? raw.latency_total_ms : null,
    request_body_bytes: requestBodyBytes(raw),
    request_meta: buildRequestMeta(raw),
    // The backend does not persist a payload; we render a redaction placeholder so
    // the operator knows it was intentionally withheld (Principle 7).
    payload_summary: 'payload withheld (redacted — only routing metadata is stored)',
    classifier_output: {
      task_type: raw.classifier?.task_type ?? '',
      complexity: raw.classifier?.complexity ?? '',
      confidence: typeof raw.classifier?.confidence === 'number' ? raw.classifier.confidence : 0,
      decided_by: normalizeDecidedBy(raw.classifier?.decided_by),
      rules_confidence:
        typeof raw.classifier?.rules_confidence === 'number'
          ? raw.classifier.rules_confidence
          : null,
      matched_dimensions: matchedDimensions(raw.classifier?.explanation),
      constraints: normalizeConstraints(raw.classifier?.constraints),
    },
    eval_triggered: raw.classifier?.decided_by === 'eval' || evalCacheHit !== null,
    eval_cache_hit: evalCacheHit,
    eval_model: typeof raw.classifier?.eval_model === 'string' ? raw.classifier.eval_model : null,
    eval_latency_ms:
      typeof raw.classifier?.eval_latency_ms === 'number' ? raw.classifier.eval_latency_ms : null,
    eval_fallback_reason:
      typeof raw.classifier?.fallback_reason === 'string' ? raw.classifier.fallback_reason : null,
    matched_policy: raw.policy?.matched_policy_id ?? null,
    policy_reason: raw.policy?.reason ?? null,
    lane_candidates: Array.isArray(raw.lane?.candidate_chain) ? raw.lane.candidate_chain : [],
    provider_attempts: attempts.map((a, index) => ({
      model: String(a.alias ?? ''),
      provider:
        nonEmptyString(a.provider_name) ??
        aliasPrefix(nonEmptyString(a.alias)) ??
        nonEmptyString(a.provider_model),
      provider_model: nonEmptyString(a.provider_model),
      serving_account:
        (account &&
        a.skipped !== true &&
        (raw.final?.model_alias
          ? nonEmptyString(a.alias) === nonEmptyString(raw.final.model_alias)
          : index === attempts.findLastIndex((attempt) => attempt.skipped !== true))
          ? account
          : null) ?? attemptAccount(a, nonEmptyString(a.provider_name)),
      outcome: attemptOutcome(a),
      skip_reason: a.skip_reason ?? undefined,
      latency_ms: typeof a.latency_ms === 'number' ? a.latency_ms : 0,
      error_class: a.error_class ?? undefined,
      error_detail: attemptErrorDetail(a),
    })),
    response_meta:
      status === 'ok'
        ? {
            model_alias: raw.final?.model_alias ?? null,
            provider_model: raw.final?.provider_model ?? null,
            // The value the UPSTREAM echoed back on its response object — a response
            // fact (proof it accepted the id), not a request one. Absent unless it
            // actually came back; what the client SENT lives in the captured payload.
            ...(raw.safety_identifier ? { safety_identifier: raw.safety_identifier } : {}),
          }
        : null,
    error:
      status === 'error'
        ? {
            error_class: String(raw.final?.error_reason ?? 'upstream_error'),
            upstream_status:
              typeof raw.final?.error_detail?.upstream_status === 'number'
                ? raw.final.error_detail.upstream_status
                : null,
            message:
              nonEmptyString(raw.final?.error_detail?.message) ??
              String(raw.final?.error_reason ?? 'request failed'),
            provider_raw: raw.final?.error_detail?.provider_raw ?? null,
          }
        : null,
    // Cost split from the record (docs/07 "cost breakdown (incl. eval cost)"): eval self-cost is
    // SEPARATE from completion cost (Principle 5). Unknown (null) parts render as 0 so all
    // four lines stay visible; legacy records (no cost_breakdown) fall back to the
    // summed attempts as completion. The backend does not bill a separate routing
    // self-cost, so routing_usd stays 0.
    cost_breakdown: buildCostBreakdown(raw, completion),
    // Served-completion token accounting (same source + derivation as the list
    // row), for the detail "Token usage" card. All-null on a legacy record.
    usage: toUsage(raw),
    // True throughput + its denominator + the companion TTFB, for the detail card.
    // All null on a non-streaming / legacy record → each renders '—'.
    tps: computeTps(raw),
    client_kind: nonEmptyString(raw.client_kind),
    generation_ms: typeof raw.generation_ms === 'number' ? raw.generation_ms : null,
    ttfb_ms: computeTtfbMs(raw),
  };
}

// Filters + pagination for the request-debug list. `start`/`end` are epoch ms
// (the date-range preset is resolved to an absolute window in the page loader so
// the gateway stays timezone-agnostic); `decidedBy` is the classification-stage
// layer (Principle 5). All fields optional — an omitted field is simply not sent.
export interface RequestsQueryParams {
  page?: number;
  pageSize?: number;
  status?: RequestListItem['status'];
  decidedBy?: RequestListItem['decided_by'];
  lane?: string;
  // Contains search over requested model, served model alias and selected lane /
  // public channel. Kept as `model` for URL/API compatibility.
  model?: string;
  // Exact api_key_id scope (the key detail page's request list). Serialized as
  // `key_id` to match the backend schema.
  keyId?: string;
  // Exact session reference. Serialized as `session_ref` so the browser URL
  // matches the gateway query contract without exposing a raw internal field name.
  sessionRef?: string;
  start?: number;
  end?: number;
}

// One page of mapped rows + the full filtered total, so the view can render
// "Page X of Y" without a second request.
export interface RequestsPage {
  items: RequestListItem[];
  total: number;
  page: number;
  pageSize: number;
}

// Serialize the filter/pagination params to a querystring, skipping anything
// undefined/empty. `decidedBy` -> `decided_by` to match the backend schema.
function buildRequestsQuery(params: RequestsQueryParams): string {
  const qs = new URLSearchParams();
  if (params.page !== undefined) qs.set('page', String(params.page));
  if (params.pageSize !== undefined) qs.set('pageSize', String(params.pageSize));
  if (params.status) qs.set('status', params.status);
  if (params.decidedBy) qs.set('decided_by', params.decidedBy);
  if (params.lane) qs.set('lane', params.lane);
  if (params.model) qs.set('model', params.model);
  if (params.keyId) qs.set('key_id', params.keyId);
  if (params.sessionRef) qs.set('session_ref', params.sessionRef);
  if (params.start !== undefined) qs.set('start', String(params.start));
  if (params.end !== undefined) qs.set('end', String(params.end));
  return qs.toString();
}

// GET /admin/api/requests -> { items, total, page, pageSize }. The backend applies
// the filters + numbered pagination at the SQL layer (time DESC); we map each row
// to the docs/07 UI contract and pass the totals straight through.
export async function listRequests(params: RequestsQueryParams = {}): Promise<RequestsPage> {
  const query = buildRequestsQuery(params);
  const url = query ? `${BASE}?${query}` : BASE;
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  const body = await asJson<{
    items?: RawDecisionRecord[];
    total?: number;
    page?: number;
    pageSize?: number;
  }>(res);
  const rows = Array.isArray(body.items) ? body.items : [];
  return {
    items: rows.map(toListItem),
    total: typeof body.total === 'number' ? body.total : rows.length,
    page: typeof body.page === 'number' ? body.page : (params.page ?? 1),
    pageSize: typeof body.pageSize === 'number' ? body.pageSize : rows.length,
  };
}

// GET /admin/api/requests/:requestId -> RequestDetail (full trail) | throws on 404.
export async function getRequest(requestId: string): Promise<RequestDetail> {
  const res = await fetch(`${BASE}/${encodeURIComponent(requestId)}`, {
    headers: { accept: 'application/json' },
  });
  const raw = await asJson<RawDecisionRecord>(res);
  return toDetail(raw);
}

// The full captured request/response bodies (admin "System Settings" →
// capture_payloads). `captured:false` means this request was served while capture
// was OFF (or the row was pruned by retention) — the UI then shows a clear
// "not recorded" notice instead of the bodies.
export interface RequestPayloadView {
  captured: boolean;
  source?: 'payload' | 'session' | 'unavailable';
  reason?:
    | 'no_session'
    | 'metadata_only'
    | 'session_unavailable'
    | 'session_incomplete'
    | 'session_recovery_limited'
    | 'response_unavailable';
  exact?: boolean;
  browser_recoverable?: boolean;
  fidelity?: 'exact' | 'semantic' | 'partial' | string;
  request?: unknown;
  response?: unknown;
  // The EXACT body forwarded upstream — AFTER memory injection + protocol
  // translation. This is what the model actually received (the inbound `request`
  // is what the client sent). Null/absent when no provider served or pre-feature.
  upstream_request?: unknown;
  created_at?: number;
  parts?: {
    request: boolean;
    response: boolean;
    upstream_request: boolean;
  };
}

export type RequestPayloadPartName = 'request' | 'response' | 'upstream_request';

export interface RequestPayloadPartView {
  captured: boolean;
  source?: 'payload' | 'session' | 'unavailable';
  reason?:
    | 'no_session'
    | 'metadata_only'
    | 'session_unavailable'
    | 'session_incomplete'
    | 'session_recovery_limited'
    | 'response_unavailable';
  exact?: boolean;
  fidelity?: 'exact' | 'semantic' | 'partial' | string;
  part?: RequestPayloadPartName;
  value?: unknown;
  created_at?: number;
}

// GET /admin/api/requests/:requestId/payload -> the captured bodies. Resolves to
// { captured:false } on any error (missing row / capture off) so the detail page
// degrades gracefully and never white-screens.
export async function getRequestPayload(requestId: string): Promise<RequestPayloadView> {
  try {
    const res = await fetch(`${BASE}/${encodeURIComponent(requestId)}/payload`, {
      headers: { accept: 'application/json' },
    });
    if (!res.ok) return { captured: false };
    return (await res.json()) as RequestPayloadView;
  } catch {
    return { captured: false };
  }
}

export async function getRequestPayloadMeta(requestId: string): Promise<RequestPayloadView> {
  try {
    const res = await fetch(`${BASE}/${encodeURIComponent(requestId)}/payload?part=meta`, {
      headers: { accept: 'application/json' },
    });
    if (!res.ok) return { captured: false };
    return (await res.json()) as RequestPayloadView;
  } catch {
    return { captured: false };
  }
}

export async function getRequestPayloadPart(
  requestId: string,
  part: RequestPayloadPartName,
): Promise<RequestPayloadPartView> {
  try {
    const res = await fetch(
      `${BASE}/${encodeURIComponent(requestId)}/payload?part=${encodeURIComponent(part)}`,
      {
        headers: { accept: `${ENCODED_PAYLOAD_MEDIA_TYPE}, application/json` },
      },
    );
    if (!res.ok) return { captured: false };
    if (res.headers.get('content-type')?.includes(ENCODED_PAYLOAD_MEDIA_TYPE)) {
      const text = await res.text();
      const value = await rehydratePayloadBlobs(parseMaybeJson(text));
      const createdAtHeader = res.headers.get('x-helm-payload-created-at');
      const createdAt = createdAtHeader === null ? Number.NaN : Number(createdAtHeader);
      return {
        captured: true,
        source: 'payload',
        exact: true,
        fidelity: 'exact',
        part,
        value,
        ...(Number.isFinite(createdAt) ? { created_at: createdAt } : {}),
      };
    }
    return (await res.json()) as RequestPayloadPartView;
  } catch {
    return { captured: false };
  }
}

function parseMaybeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function collectPayloadBlobRefs(value: unknown, refs: Set<string>): void {
  if (typeof value === 'string') {
    const match = PAYLOAD_BLOB_REF.exec(value);
    if (match?.[2]) refs.add(match[2]);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectPayloadBlobRefs(item, refs);
    return;
  }
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectPayloadBlobRefs(item, refs);
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32_768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32_768));
  }
  return btoa(binary);
}

function restorePayloadBlobRefs(value: unknown, blobs: ReadonlyMap<string, string>): unknown {
  if (typeof value === 'string') {
    const match = PAYLOAD_BLOB_REF.exec(value);
    const data = match?.[2] ? blobs.get(match[2]) : undefined;
    return data === undefined ? value : `${match?.[1] ?? ''}${data}`;
  }
  if (Array.isArray(value)) return value.map((item) => restorePayloadBlobRefs(item, blobs));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, restorePayloadBlobRefs(item, blobs)]),
    );
  }
  return value;
}

async function rehydratePayloadBlobs(value: unknown): Promise<unknown> {
  const refs = new Set<string>();
  collectPayloadBlobRefs(value, refs);
  const blobs = new Map<string, string>();
  await Promise.all(
    [...refs].map(async (sha256) => {
      const response = await fetch(`${PAYLOAD_BLOB_BASE}/${sha256}`);
      if (!response.ok) return;
      blobs.set(sha256, bytesToBase64(new Uint8Array(await response.arrayBuffer())));
    }),
  );
  return restorePayloadBlobRefs(value, blobs);
}

// ── Client-side transcript rebuild ───────────────────────────────────────────
// See the top-of-file @helm/shared import for why this one exception to the
// "admin imports NO core/gateway business logic" rule exists.

export interface SessionRevisionView extends SessionRevisionForRestore {
  sequence: number;
  createdAt: number;
}

export interface SessionRevisionsPageView {
  captured: boolean;
  reason?: 'no_session' | 'metadata_only' | 'session_unavailable' | 'session_recovery_limited';
  sessionRef?: string;
  targetRequestId?: string;
  nextSequence?: number | null;
  revisions?: SessionRevisionView[];
}

export interface SessionTimelineEntry {
  recorded_at: string;
  sequence: number;
  request: unknown;
  response: unknown;
}

export interface RebuiltSessionTranscript {
  request: unknown;
  response?: unknown;
  timeline: SessionTimelineEntry[];
}

// GET /admin/api/requests/:id/session-revisions?after=<seq> -> one raw revision page.
export async function getSessionRevisionsPage(
  requestId: string,
  afterSequence?: number,
): Promise<SessionRevisionsPageView> {
  const suffix = afterSequence === undefined ? '' : `?after=${encodeURIComponent(afterSequence)}`;
  try {
    const res = await fetch(`${BASE}/${encodeURIComponent(requestId)}/session-revisions${suffix}`, {
      headers: { accept: 'application/json' },
    });
    if (!res.ok) return { captured: false };
    return (await res.json()) as SessionRevisionsPageView;
  } catch {
    return { captured: false };
  }
}

function parseSessionJson(value: string | null | undefined): unknown {
  if (value == null) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

// Walk the keyset cursor only until the requested revision is present, then rebuild
// its request + response and expose the raw revision pairs in recorded-time order.
// Throws on an unavailable/incomplete session so the caller can surface one error.
export async function rebuildSessionTranscript(
  requestId: string,
): Promise<RebuiltSessionTranscript> {
  const revisions: SessionRevisionView[] = [];
  let after: number | undefined;
  let targetRequestId: string | undefined;
  for (;;) {
    const page = await getSessionRevisionsPage(requestId, after);
    if (!page.captured) throw new Error(page.reason ?? 'session unavailable');
    targetRequestId = page.targetRequestId ?? requestId;
    if (page.revisions) revisions.push(...page.revisions);
    if (page.revisions?.some((revision) => revision.requestId === targetRequestId)) break;
    const next = page.nextSequence;
    // Stop at the final page, or if the cursor fails to advance (defensive: a stuck
    // cursor would otherwise loop forever).
    if (next === null || next === undefined || next === after) break;
    after = next;
  }
  const target = revisions.find((revision) => revision.requestId === targetRequestId);
  if (!target) throw new Error(`unknown session revision: ${targetRequestId}`);
  const timeline = revisions
    .filter((revision) => revision.sequence <= target.sequence)
    .sort((a, b) => a.createdAt - b.createdAt || a.sequence - b.sequence)
    .map((revision) => ({
      recorded_at: new Date(revision.createdAt).toISOString(),
      sequence: revision.sequence,
      request: parseSessionJson(revision.requestDeltaJson),
      response: parseSessionJson(revision.responseJson),
    }));
  const request = JSON.parse(restoreSessionRevisionJson(revisions, targetRequestId)) as unknown;
  return target.responseJson == null
    ? { request, timeline }
    : { request, response: parseSessionJson(target.responseJson), timeline };
}

// POST /admin/api/requests/:requestId/replay -> { trace_id } | throws. Re-issues the
// (optionally edited) request body through the gateway as an ISOLATED debug re-run
// and returns the NEW trace id so the page can navigate to the recorded result.
// The `request` is the full OpenAI chat body the operator confirmed in the dialog;
// identity/caps are reconstructed server-side from the ORIGINAL request's key, or —
// when that key was deleted/revoked — from a live root key (409 only if neither
// exists). Either way the browser never handles a plaintext key — Principle 7.
// `signal` lets the dialog's Cancel abort the wait — the gateway sees the request
// abort and cancels the in-flight upstream run (the route forwards its own signal).
export async function replayRequest(
  requestId: string,
  request: unknown,
  signal?: AbortSignal,
): Promise<{ trace_id: string }> {
  const res = await fetch(`${BASE}/${encodeURIComponent(requestId)}/replay`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ request }),
    signal,
  });
  return asJson<{ trace_id: string }>(res);
}
