// The shapes the shared request-detail components read. Structural on purpose: the admin and the
// portal each map the gateway record into their own `RequestDetail`, and both satisfy these.
import type { TrailDetail, TrailServingAccount } from './route-trail.js';

export type UsageMeasurement = 'reported' | 'estimated_partial' | 'unknown';

/** Token accounting of one request. `null` is "not measured", distinct from a measured 0. */
export interface UsageView {
  measurement: UsageMeasurement;
  input: number | null;
  output: number | null;
  cached: number | null;
  cacheCreation: number | null;
  nonCached: number | null;
  total: number | null;
}

export interface CostView {
  routing_usd: number;
  eval_usd: number | null;
  completion_usd: number | null;
  total_usd: number | null;
}

// ── What the app decides about the words, the names and the links on the page ─────────────

/** How the viewer may name an upstream account (the real one, a privacy alias, a pseudonym). */
export interface AccountNaming {
  /** The account that served the request, as shown on the page. */
  label: (account: TrailServingAccount) => string;
  title?: (account: TrailServingAccount) => string | undefined;
  /** An account compared inside the selection table. */
  candidate: (providerId: string, account: string) => string;
  candidateTitle?: (providerId: string, account: string) => string | undefined;
}

export interface DetailDeps {
  naming: AccountNaming;
  /** English label (an i18n key) of a recorded value of one kind: lane, effort, task type … */
  enumLabel: (group: EnumGroup, value: string | null | undefined) => string;
  /** The recognised client application of a request in the viewer's language; null when unknown. */
  clientLabel: (kind: string | null | undefined) => string | null;
  /** Lane and policy names become links where the app has a page for them. */
  links?: {
    lane?: (lane: string) => string | undefined;
    policy?: (id: string) => string | undefined;
  };
}

/** The kind of a recorded value (`lane`, `effort`, `taskType` …); the app owns the table. */
export type EnumGroup = string;

/** What the routing stage and the summary read from a request. */
export interface RouteDetailView extends TrailDetail {
  protocol?: string | null;
  client_kind?: string | null;
  key_name: string | null;
  key_prefix: string | null;
  requested_model: string | null;
  final_model: string | null;
  served_provider: string | null;
  latency_ms: number | null;
  ttfb_ms: number | null;
  usage: UsageView;
  cost_breakdown: CostView;
}

// ── The whole request page ────────────────────────────────────────────────────────────────

export type PayloadPartName = 'request' | 'response' | 'upstream_request';

/** Which captured bodies exist for a request (the bodies themselves load on demand). */
export interface PayloadView {
  captured: boolean;
  source?: 'payload' | 'session' | 'unavailable';
  reason?: string;
  exact?: boolean;
  browser_recoverable?: boolean;
  request?: unknown;
  response?: unknown;
  upstream_request?: unknown;
  parts?: Record<PayloadPartName, boolean>;
}

/** One body as the app's API returns it. */
export interface PayloadPartResult {
  captured: boolean;
  part?: PayloadPartName;
  value?: unknown;
  /** Archived images whose bytes could not be loaded (the references are still in the body). */
  detached_media?: boolean;
}

/** A conversation rebuilt in the browser from the stored session revisions. */
export interface RebuiltTranscript {
  request: unknown;
  response?: unknown;
}

/** What the request page reads from a request. */
export interface DetailView extends RouteDetailView {
  stream_outcome: 'completed' | 'incomplete' | 'failed' | 'client_aborted' | 'truncated' | null;
  request_id: string;
  trace_id: string;
  ts: string;
  reasoning_effort: string | null;
  request_body_bytes: number | null;
  request_meta: Record<string, unknown>;
  response_meta: Record<string, unknown> | null;
  error: {
    error_class: string;
    upstream_status: number | null;
    message: string;
    provider_raw: unknown;
  } | null;
  tps: number | null;
  generation_ms: number | null;
  /** The memory the request used; the app draws it (the admin and the portal read it differently). */
  memory?: unknown;
}

/** What the app's own actions (Retry in the admin, Replay in the portal) may ask of the page. */
export interface DetailController {
  /** The part was captured for this request. */
  has: (part: PayloadPartName) => boolean;
  /** Load a part (once) and return its value. */
  load: (part: PayloadPartName) => Promise<unknown>;
  loading: (part: PayloadPartName) => boolean;
  value: (part: PayloadPartName) => unknown;
}
