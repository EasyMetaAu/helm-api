// Pure helpers for the route timeline of a request's detail page. Both apps feed their
// own recorded trail in; nothing here recomputes routing. It only reads what was
// recorded and says, for each candidate, what happened to it.

export type CandidateState = 'used' | 'skipped' | 'failed' | 'untried';

export interface CandidateRow {
  /** 1-based place in the candidate order. */
  position: number;
  name: string;
  state: CandidateState;
  /** The recorded reason, only for a skipped candidate (a raw code the app labels). */
  reason?: string;
}

interface AttemptLike {
  model: string;
  provider: string | null;
  outcome: string;
  skip_reason?: string | null;
}

// A candidate is written either as the model alias the attempt records ("openai-codex/gpt-x")
// or as the bare model of a named provider. Try both so the match survives either shape.
function matches(name: string, attempt: AttemptLike): boolean {
  return (
    attempt.model === name ||
    (attempt.provider !== null && `${attempt.provider}/${attempt.model}` === name)
  );
}

/**
 * Every candidate, in order, with its fate: the one that served the request, the ones the
 * capability filter skipped (with the recorded reason), the ones that were tried and failed,
 * and the ones never reached. Nothing is dropped, so the whole chain can be shown.
 */
export function candidateStates(
  candidates: readonly string[],
  attempts: readonly AttemptLike[],
): CandidateRow[] {
  return candidates.map((name, index) => {
    const hits = attempts.filter((attempt) => matches(name, attempt));
    const base = { position: index + 1, name };
    if (hits.some((attempt) => attempt.outcome === 'success')) return { ...base, state: 'used' };
    const skipped = hits.find((attempt) => attempt.outcome === 'skipped');
    if (skipped) {
      return {
        ...base,
        state: 'skipped',
        ...(skipped.skip_reason ? { reason: skipped.skip_reason } : {}),
      };
    }
    if (hits.length > 0) return { ...base, state: 'failed' };
    return { ...base, state: 'untried' };
  });
}

interface SelectionCandidateLike {
  quota_fresh: boolean;
  quota_pressure: number | null;
  ttft_ms: number | null;
}

/**
 * Which optional columns of the account-selection table have anything to show. A column
 * where every row says "unknown" is noise, so it is left out.
 */
export function selectionColumns(candidates: readonly SelectionCandidateLike[]): {
  quota: boolean;
  ttft: boolean;
} {
  return {
    quota: candidates.some((c) => c.quota_fresh && c.quota_pressure !== null),
    ttft: candidates.some((c) => c.ttft_ms !== null),
  };
}
