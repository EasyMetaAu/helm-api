// The one plain sentence at the top of a request's detail page (the conclusion bar).
// It states the outcome first and the reason in everyday words, so nobody has to scroll
// to the bottom for "why did this fail". Pure: both apps pass their own translator and
// error-class label lookup, and the strings below are listed in each app's
// `extraction-anchors.svelte` so the i18n extractor keeps them.

export type ConclusionKind = 'success' | 'failure' | 'partial' | 'aborted' | 'unverified' | 'none';
export type ConclusionTone = 'success' | 'danger' | 'warning' | 'neutral';

export interface Conclusion {
  kind: ConclusionKind;
  tone: ConclusionTone;
  text: string;
  /** A technical caveat that does not change the outcome; shown as a second muted line. */
  note?: string;
}

/** The slice of a request detail the sentence needs (admin and portal both satisfy it). */
export interface ConclusionInput {
  status: 'ok' | 'error';
  stream_outcome: 'completed' | 'incomplete' | 'failed' | 'client_aborted' | 'truncated' | null;
  final_model: string | null;
  lane: string;
  provider_attempts: ReadonlyArray<{ outcome: string }>;
  error: { error_class: string; upstream_status: number | null; message: string } | null;
}

export interface ConclusionDeps {
  t: (key: string, vars?: Record<string, string | number>) => string;
  /** Plain-words label for an error class (the apps map it through their attempt codes). */
  errorLabel: (errorClass: string) => string;
  /** Set when OpenAI's organization billing benefit rejected the request (Codex BYOK). */
  restrictedAccount?: string | null;
}

const MESSAGE_LIMIT = 140;

// The upstream message on one line, capped. Skipped when it only repeats
// the error class or the generic placeholder, so the sentence never says "x: x".
function shortMessage(message: string, errorClass: string, label: string): string {
  const text = message.replace(/\s+/g, ' ').trim();
  if (!text || text === errorClass || text === label || text === 'request failed') return '';
  return text.length > MESSAGE_LIMIT ? `${text.slice(0, MESSAGE_LIMIT).trimEnd()}…` : text;
}

function lanePart(input: ConclusionInput, t: ConclusionDeps['t']): string {
  return input.lane ? ` · ${t('Lane {lane}', { lane: input.lane })}` : '';
}

export function buildConclusion(input: ConclusionInput, deps: ConclusionDeps): Conclusion {
  const { t } = deps;
  const model = input.final_model;

  if (input.stream_outcome === 'client_aborted') {
    return {
      kind: 'aborted',
      tone: 'warning',
      text: t('The client disconnected before the response completed.'),
    };
  }

  if (input.status === 'error') {
    let reason: string;
    if (deps.restrictedAccount) {
      reason = t('OpenAI blocked Codex usage for {account}.', { account: deps.restrictedAccount });
    } else if (input.error) {
      const label = deps.errorLabel(input.error.error_class);
      const message = shortMessage(input.error.message, input.error.error_class, label);
      reason = message ? `${label}: ${message}` : label;
    } else {
      reason = t('The response did not complete.');
    }
    const tried = input.provider_attempts.filter((a) => a.outcome !== 'skipped').length;
    const suffix =
      tried === 0
        ? ''
        : ` · ${tried === 1 ? t('Tried 1 candidate') : t('Tried {count} candidates', { count: tried })}`;
    return { kind: 'failure', tone: 'danger', text: `${reason}${suffix}` };
  }

  if (model && input.stream_outcome && input.stream_outcome !== 'completed') {
    return {
      kind: 'partial',
      tone: 'warning',
      text: `${t('Only part of the response was delivered by {model}', { model })}${lanePart(input, t)}`,
    };
  }

  if (model && input.stream_outcome === 'completed') {
    return {
      kind: 'success',
      tone: 'success',
      text: `${t('Completed by {model}', { model })}${lanePart(input, t)}`,
    };
  }

  if (model) {
    // status is ok here, so the request did succeed: the dot stays green and only the
    // muted note carries the caveat (a grey dot read as "unknown" for every non-stream call).
    return {
      kind: 'unverified',
      tone: 'success',
      text: `${t('Completed by {model}', { model })}${lanePart(input, t)}`,
      note: t('The request succeeded; stream completion was not recorded.'),
    };
  }

  return { kind: 'none', tone: 'neutral', text: t('No completion evidence was recorded.') };
}
