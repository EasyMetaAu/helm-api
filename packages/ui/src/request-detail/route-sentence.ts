// The one plain sentence that says HOW the lane was chosen ("Policy X selected lane Y.").
// Shared by the request-detail "How it was routed" card heading (muted, next to the title) and
// the longer routing summary, so the wording lives in one place. Pure: the caller passes its
// translator.

type Translate = (key: string, params?: Record<string, string | number>) => string;

export interface RouteSentenceInput {
  lane: string;
  policy_reason?: string | null;
  matched_policy?: string | null;
  classifier_output: { decided_by?: string | null };
}

/** The sentence, or '' when the record says nothing about how the lane was chosen. */
export function routeSentence(d: RouteSentenceInput, t: Translate): string {
  const lane = d.lane || '—';
  if (d.policy_reason === 'stateful Responses continuation') {
    return t('This conversation must continue with the provider holding its state.');
  }
  if (d.policy_reason === 'explicit model passthrough') {
    return t('The client chose an exact model; Helm passed the request to it.');
  }
  if (d.matched_policy) {
    return t('Policy {policy} selected lane {lane}.', { policy: d.matched_policy, lane });
  }
  const by = d.classifier_output.decided_by;
  if (d.lane && by === 'fallback') return t('Classification used the fallback lane: {lane}.', { lane });
  if (d.lane && by === 'rules') return t('Routing rules selected lane {lane}.', { lane });
  if (d.lane && by === 'eval') return t('The classifier model selected lane {lane}.', { lane });
  if (d.lane) return t('Recorded lane: {lane}.', { lane });
  return '';
}

/** The same sentence without its closing full stop, for use as a muted heading note. */
export function routeNote(d: RouteSentenceInput, t: Translate): string {
  return routeSentence(d, t).replace(/[.。]$/, '');
}
