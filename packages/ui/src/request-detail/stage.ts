// What the routing stage draws, as pure functions of the recorded trail. Nothing is
// recomputed: each candidate of the lane chain gets the state the attempts recorded for it, the
// classification stage gets its three pills, and the footer gets its counts. Classification
// (the strip) and the execution fallback (the candidate rows) stay separate, as ever.

import type { TrailAttempt, TrailDetail, TrailServingAccount } from './route-trail.js';

/** How many candidate rows show before "+N more". */
export const STAGE_ROWS_SHOWN = 5;

export type StageState = 'served' | 'partial' | 'failed' | 'skipped' | 'idle';

export interface StageRow {
  /** 1-based place in the candidate order. */
  position: number;
  /** The candidate exactly as recorded. */
  name: string;
  provider: string | null;
  /** The candidate without its provider prefix. */
  model: string;
  state: StageState;
  /** Tries on this candidate (a skip is not a try). */
  attempts: number;
  /** Latency of the try that decided the row; null when nothing ran. */
  latencyMs: number | null;
  errorClass: string | null;
  upstreamStatus: number | null;
  skipReason: string | null;
  account: TrailServingAccount | null;
  /** Index into the recorded attempts of the try the row stands for; -1 when none. */
  attemptIndex: number;
}

// A candidate is written either as the alias the attempt records ("openai-codex/gpt-6") or as
// the bare model of a named provider; accept both, as the trail's own matching does.
function matches(name: string, attempt: TrailAttempt): boolean {
  return (
    attempt.model === name ||
    (attempt.provider !== null && `${attempt.provider}/${attempt.model}` === name)
  );
}

function splitName(name: string, provider: string | null): { provider: string | null; model: string } {
  if (provider && name.startsWith(`${provider}/`)) {
    return { provider, model: name.slice(provider.length + 1) };
  }
  const slash = name.indexOf('/');
  if (slash > 0) return { provider: provider ?? name.slice(0, slash), model: name.slice(slash + 1) };
  return { provider, model: name };
}

/**
 * One row per candidate, in order, with its fate: served (the try that answered), partial (it
 * answered but the stream was cut), failed (tried, no answer), skipped (the capability filter
 * or the breaker passed it over, with the recorded reason) or idle (never reached). A chain
 * that was not recorded falls back to the attempted models, so nothing is dropped.
 */
export function stageRows(
  candidates: readonly string[],
  attempts: readonly TrailAttempt[],
  options: { partial?: boolean } = {},
): StageRow[] {
  // A model that was tried but is not in the recorded chain (a pinned model, an older record
  // that names lanes) still gets its row after the chain, so the answer is never dropped.
  const unnamed = attempts.filter((attempt) => !candidates.some((name) => matches(name, attempt)));
  const names =
    candidates.length > 0
      ? [
          ...candidates,
          ...new Set(
            unnamed.map((attempt) =>
              attempt.provider && !attempt.model.startsWith(`${attempt.provider}/`)
                ? `${attempt.provider}/${attempt.model}`
                : attempt.model,
            ),
          ),
        ]
      : [...new Set(attempts.map((attempt) => attempt.model))];
  return names.map((name, index): StageRow => {
    const hits = attempts.filter((attempt) => matches(name, attempt));
    const tried = hits.filter((attempt) => attempt.outcome !== 'skipped');
    const success = tried.findLast((attempt) => attempt.outcome === 'success');
    const skipped = hits.find((attempt) => attempt.outcome === 'skipped');
    const decisive = success ?? tried.at(-1) ?? skipped ?? null;
    const { provider, model } = splitName(name, decisive?.provider ?? null);
    const state: StageState = success
      ? options.partial
        ? 'partial'
        : 'served'
      : tried.length > 0
        ? 'failed'
        : skipped
          ? 'skipped'
          : 'idle';
    const ran = state === 'served' || state === 'partial' || state === 'failed';
    const last = ran ? (success ?? tried.at(-1) ?? null) : null;
    return {
      position: index + 1,
      name,
      provider,
      model,
      state,
      attempts: tried.length,
      latencyMs: last ? last.latency_ms : null,
      errorClass: state === 'failed' ? (last?.error_class ?? last?.outcome ?? null) : null,
      upstreamStatus: state === 'failed' ? (last?.error_detail?.upstream_status ?? null) : null,
      skipReason: state === 'skipped' ? (skipped?.skip_reason ?? null) : null,
      account: last?.serving_account ?? null,
      attemptIndex: decisive ? attempts.indexOf(decisive) : -1,
    };
  });
}

/**
 * The rows to draw: the first five, then "+N more". The row that answered stays visible even
 * when it sits behind the fold (`keepServed`), so the stage never hides its own answer.
 */
export function foldRows(
  rows: readonly StageRow[],
  expanded: boolean,
  options: { keepServed?: boolean } = {},
): { shown: StageRow[]; hidden: number } {
  if (expanded || rows.length <= STAGE_ROWS_SHOWN) return { shown: [...rows], hidden: 0 };
  const shown = rows.slice(0, STAGE_ROWS_SHOWN);
  if (options.keepServed) {
    const served = rows.slice(STAGE_ROWS_SHOWN).find((row) => row.state === 'served');
    if (served) shown.push(served);
  }
  return { shown, hidden: rows.length - shown.length };
}

export interface StageStripStep {
  id: 'rules' | 'eval' | 'policy';
  /** `decided` (ink), `ran` (ran, did not decide: hollow) or `idle` (not triggered: dashed). */
  state: 'decided' | 'ran' | 'idle';
}

/** Rules → Eval → Policy: which stage decided the verdict and the lane, which only ran. */
export function classificationStrip(detail: {
  decided_by: TrailDetail['classifier_output']['decided_by'];
  eval_triggered: boolean;
  matched_policy: string | null;
}): StageStripStep[] {
  return [
    { id: 'rules', state: detail.decided_by === 'rules' ? 'decided' : 'ran' },
    {
      id: 'eval',
      state: detail.decided_by === 'eval' ? 'decided' : detail.eval_triggered ? 'ran' : 'idle',
    },
    { id: 'policy', state: detail.matched_policy ? 'decided' : 'idle' },
  ];
}

/** English label (and i18n key) of the protocol a request arrived on; null when unknown. */
export function protocolLabel(protocol: string | null | undefined): string | null {
  switch (protocol) {
    case 'openai_chat':
      return 'Chat';
    case 'openai_responses':
      return 'Responses';
    case 'anthropic_messages':
      return 'Messages';
    case 'gemini':
      return 'Gemini';
    default:
      return null;
  }
}

export interface StageSummary {
  /** Tries made (a skip is not a try). */
  attempts: number;
  /** Candidates tried beyond the first one. */
  fallbacks: number;
  /** Index (in the rows) of the row that answered; -1 when none did. */
  servedIndex: number;
}

export function stageSummary(rows: readonly StageRow[]): StageSummary {
  const tried = rows.filter((row) => row.attempts > 0).length;
  return {
    attempts: rows.reduce((sum, row) => sum + row.attempts, 0),
    fallbacks: Math.max(0, tried - 1),
    servedIndex: rows.findIndex((row) => row.state === 'served' || row.state === 'partial'),
  };
}
