// The one-line descriptions of the lanes shipped in config/lanes.yaml, as English source
// strings. They show through i18n; a description the operator wrote (a custom lane, or a
// factory lane whose text was changed) is shown exactly as written.
//
// Every text here is listed in lib/i18n/extraction-anchors.svelte so `i18n:sync` keeps it,
// and lane-purposes.test.ts checks this table against config/lanes.yaml.
export const FACTORY_LANE_PURPOSES: Readonly<Record<string, string>> = {
  economy: 'Cheap and fast for simple tasks',
  balanced: 'Default quality/cost tradeoff (classification fallback terminal)',
  premium: 'Strong reasoning and high quality',
  coding: 'Coding-capable models for code generation / editing',
  json: 'Strict structured-output (JSON) responses',
  tool_use: 'Reliable function / tool calling',
  vision: 'Multimodal / image understanding',
  'claude-fable': 'Anthropic Claude Fable 5.1 tier — Mythos-class autonomous work',
  'claude-haiku': 'Anthropic Claude Haiku tier — cheap/fast',
  'claude-opus': 'Claude Opus 5.6 via Anthropic subscription',
  'claude-sonnet': 'Anthropic Claude Sonnet tier — balanced Claude',
  'gemini-flash': 'Google Gemini Flash tier — fast multimodal',
  'gemini-image': 'Gemini image — Nano Banana 3 via Google and ZenMux Vertex',
  'gemini-pro': 'Google Gemini Pro tier — strong multimodal reasoning',
  'gpt-astra': 'OpenAI GPT-6.3 Astra — flagship reasoning/coding',
  'gpt-image': 'GPT Image 2 via ChatGPT subscription',
  'gpt-luna': 'OpenAI gpt-6-luna — efficient high-volume tasks',
  'gpt-sol': 'OpenAI GPT-6.1 Sol — complex coding and agentic workflows',
  'gpt-terra': 'OpenAI GPT-6.1 Terra — visual reasoning, computer use, and writing',
  kimi: 'Kimi K3.2 Flash with K3.1 Pro fallback (1M context)',
  'jev-decision': 'Structured Jev decisions',
  grok: 'Stable Grok channel; update only this primary when Grok changes version',
  'grok-fast': 'Grok Build Fast channel — higher token prices for faster responses',
  'grok-imagine-image-quality': 'Grok Imagine quality image generation via SuperGrok OAuth',
  'grok-imagine-video': 'Grok Imagine multi-reference video generation via SuperGrok OAuth',
  'grok-imagine-video-1.5-preview':
    'Grok Imagine single-image video generation via SuperGrok OAuth',
  seed3d: 'Ark dedicated media generation',
  'seedance-video-flash': 'Seedance 2.5 Flash video generation',
  'seedance-video': 'Ark dedicated media generation',
  'seedream-flash': 'Ark dedicated media generation',
  'seedream-pro': 'Ark dedicated media generation',
};

/** The description to show for a lane: translated when it is the shipped text, else as written. */
export function lanePurposeText(
  name: string,
  purpose: string | undefined,
  translate: (key: string) => string,
): string {
  if (!purpose) return '';
  return FACTORY_LANE_PURPOSES[name] === purpose ? translate(purpose) : purpose;
}
