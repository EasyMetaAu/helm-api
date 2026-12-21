// The router records WHY a lane was chosen as a short English code (`policy.reason`). This
// maps the known ones to a plain sentence (the sentence is the i18n key, so each locale
// translates it). A reason this map does not know returns null: the caller falls back to
// something readable instead of printing the code.
export interface PolicyReasonText {
  key: string;
  params?: Record<string, string>;
}

const FIXED: Record<string, string> = {
  'explicit lane passthrough': 'The client chose this lane directly.',
  'explicit model passthrough': 'The client chose an exact model; Helm passed the request to it.',
  'stateful Responses continuation':
    'This conversation must continue with the provider holding its state.',
  'stateful continuation rejected': 'This conversation could not be continued.',
  'blocked model rejected': 'This model is blocked for this key.',
  'explicit passthrough rejected': 'The chosen model is not allowed for this key.',
  'image generation (model-pinned)': 'Image generation uses the model the client chose.',
};

const ALIAS = /^model alias "(.+?)" -> lane "(.+?)"/;

export function policyReasonKey(reason: string | null | undefined): PolicyReasonText | null {
  if (!reason) return null;
  const fixed = FIXED[reason];
  if (fixed) return { key: fixed };
  const alias = ALIAS.exec(reason);
  if (alias) {
    return {
      key: 'The model name "{model}" points to lane {lane}.',
      params: { model: alias[1]!, lane: alias[2]! },
    };
  }
  return null;
}
