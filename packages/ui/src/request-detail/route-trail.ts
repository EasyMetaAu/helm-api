// Types and wording helpers for the route trail of a request's detail page (RouteTrail).
// Structural on purpose: the admin and the portal each have their own `RequestDetail`
// view type, and both satisfy these. Nothing is recomputed; the trail only words what the
// gateway recorded.

import type { SelectionLike } from './selection.js';

export type Translate = (key: string, vars?: Record<string, string | number>) => string;

export interface TrailErrorDetail {
  upstream_status: number | null;
  message?: string | null;
  provider_raw: unknown;
  provider_headers: unknown;
  cause: unknown;
  stack: unknown;
}

export interface TrailServingAccount {
  kind?: string;
  provider_id: string;
  account: string;
  label?: string | null;
  selection?: SelectionLike;
}

export interface TrailAttempt {
  model: string;
  provider: string | null;
  provider_model?: string | null;
  serving_account: TrailServingAccount | null;
  outcome: string;
  latency_ms: number;
  error_class?: string | null;
  skip_reason?: string | null;
  error_detail?: TrailErrorDetail | null;
}

export interface TrailDetail {
  status: 'ok' | 'error';
  stream_outcome: string | null;
  lane: string;
  serving_account: TrailServingAccount | null;
  classifier_output: {
    task_type: string;
    complexity: string;
    confidence: number;
    decided_by: 'rules' | 'eval' | 'default' | 'fallback';
    rules_confidence: number | null;
    matched_dimensions: string[];
    constraints: Record<string, boolean>;
  };
  eval_triggered: boolean;
  eval_cache_hit: boolean | null;
  eval_model: string | null;
  eval_latency_ms: number | null;
  eval_fallback_reason: string | null;
  matched_policy: string | null;
  policy_reason: string | null;
  lane_candidates: string[];
  provider_attempts: TrailAttempt[];
}

/** What the app supplies: its translator, its account naming and its code labels. */
export interface TrailDeps {
  t: Translate;
  /** The serving account as the viewer may see it (account, privacy alias or pseudonym). */
  accountLabel: (account: TrailServingAccount) => string;
  accountTitle: (account: TrailServingAccount) => string | undefined;
  /** A compared account inside the selection table. */
  candidateAccountLabel: (providerId: string, account: string) => string;
  candidateAccountTitle?: (providerId: string, account: string) => string | undefined;
  /** English label / i18n key of an attempt outcome, skip reason or error class. */
  codeLabel: (code: string) => string;
  /** English label / i18n key of a classification value (`taskType`, `complexity`). */
  enumLabel: (group: 'taskType' | 'complexity', value: string) => string;
  /** OpenAI's organization billing benefit rejected the request (Codex BYOK). */
  isRestriction: (detail: TrailErrorDetail | null) => boolean;
  duration: (ms: number) => string;
  links?: {
    lane?: (lane: string) => string | undefined;
    policy?: (id: string) => string | undefined;
  };
}

/** Candidates beyond this many are folded behind a labelled button; 8 stay visible. */
export const CANDIDATES_FOLD_AT = 12;
export const CANDIDATES_SHOWN_FOLDED = 8;

// Attribute the classifier verdict to the stage that produced it, so an eval-decided
// verdict is never mistaken for a Layer-1 rules verdict.
export function decidedByLabel(source: TrailDetail['classifier_output']['decided_by']): string {
  switch (source) {
    case 'eval':
      return 'Decided by the Layer-2 eval model';
    case 'fallback':
      return 'Classification used the terminal fallback lane';
    case 'default':
      return 'Default (explicit passthrough or fail-open)';
    default:
      return 'Decided by Layer-1 rules';
  }
}

// Map a raw eval fail-open reason (e.g. 'eval_timeout') to a friendly i18n key.
export function evalReasonKey(reason: string): string {
  const bare = reason.startsWith('eval_') ? reason.slice(5) : reason;
  switch (bare) {
    case 'timeout':
      return 'timed out';
    case 'provider_error':
      return 'provider error';
    case 'circuit_open':
      return 'circuit open';
    case 'not_json':
      return 'returned non-JSON';
    case 'schema_invalid':
      return 'returned an invalid schema';
    default:
      return bare;
  }
}

// A one-candidate chain is a DELIBERATE pin, not a truncated chain. An unmapped reason
// renders verbatim (never blank).
export function pinReasonLabel(reason: string): string {
  switch (reason) {
    case 'stateful Responses continuation':
      return 'Conversation continuation — pinned to the provider holding the conversation state, so there is no fallback.';
    case 'explicit model passthrough':
      return 'The client named this exact model, so routing passed it through without fallback.';
    case 'image generation (model-pinned)':
      return 'Image generation is pinned to the requested model, so there is no fallback.';
    default:
      return reason;
  }
}

/** The step that failed the request: the attempts when any were made, else the chain. */
export function failedStep(detail: TrailDetail): 'attempts' | 'lanes' | null {
  if (detail.status !== 'error' || detail.stream_outcome === 'client_aborted') return null;
  return detail.provider_attempts.length > 0 ? 'attempts' : 'lanes';
}

/**
 * Which attempt row the account-selection table sits under: the attempt that served the
 * request through the recorded account (the last such success, else the last attempt that
 * used that account). -1 when nothing matches, and the table then follows the list.
 */
export function servingAttemptIndex(detail: TrailDetail): number {
  const account = detail.serving_account;
  if (!account) return -1;
  const used = (a: TrailAttempt) =>
    a.serving_account?.provider_id === account.provider_id &&
    a.serving_account.account === account.account;
  const attempts = detail.provider_attempts;
  const success = attempts.findLastIndex((a) => used(a) && a.outcome === 'success');
  return success >= 0 ? success : attempts.findLastIndex(used);
}

/** Pretty-print the (already redacted) upstream error body for the raw disclosure. */
export function showRaw(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}
