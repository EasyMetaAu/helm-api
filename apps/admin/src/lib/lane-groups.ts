// Groups the lane list by purpose for the Lanes page. Lanes carry no modality metadata, so
// the group comes from the lane NAME with explicit rules (checked in this order):
//   1. the built-in quality tiers                       -> general
//   2. a name made of a media/speech/decision word      -> specialized  (gpt-image, wan-video, bailian-speech …)
//   3. a name that starts with a known vendor           -> vendor       (claude-opus, gpt-astra, grok-fast …)
//   4. anything else (a custom lane)                    -> other
// Rule 2 comes before 3 so `gemini-image` is a capability, not a "Gemini" text lane.

export type LaneGroupId = 'general' | 'specialized' | 'vendor' | 'other';

export const LANE_GROUP_ORDER: readonly LaneGroupId[] = [
  'general',
  'specialized',
  'vendor',
  'other',
];

const GENERAL = new Set(['economy', 'balanced', 'premium', 'coding', 'json', 'tool_use', 'vision']);

const SPECIALIZED_WORDS = new Set([
  'image',
  'images',
  'imagine',
  'video',
  'speech',
  'voice',
  'tts',
  'asr',
  'transcription',
  'transcribe',
  'audio',
  'music',
  '3d',
  'seed3d',
  'seedance',
  'seedream',
  'jev',
  'embedding',
  'embeddings',
  'rerank',
]);

const VENDORS = new Set([
  'claude',
  'anthropic',
  'gpt',
  'openai',
  'gemini',
  'google',
  'grok',
  'xai',
  'qwen',
  'minimax',
  'deepseek',
  'kimi',
  'moonshot',
  'glm',
  'zhipu',
  'mistral',
  'llama',
  'doubao',
]);

export function laneGroupOf(name: string): LaneGroupId {
  const lower = name.trim().toLowerCase();
  if (GENERAL.has(lower)) return 'general';
  const words = lower.split(/[-_.\s/]+/).filter(Boolean);
  if (words.some((word) => SPECIALIZED_WORDS.has(word))) return 'specialized';
  if (words.length > 0 && VENDORS.has(words[0] as string)) return 'vendor';
  return 'other';
}

export type LaneGroup<L extends { name: string }> = { id: LaneGroupId; lanes: L[] };

/** The lanes in fixed group order; empty groups are left out and each group keeps the input order. */
export function groupLanes<L extends { name: string }>(lanes: readonly L[]): LaneGroup<L>[] {
  const byGroup = new Map<LaneGroupId, L[]>();
  for (const lane of lanes) {
    const id = laneGroupOf(lane.name);
    byGroup.set(id, [...(byGroup.get(id) ?? []), lane]);
  }
  return LANE_GROUP_ORDER.filter((id) => byGroup.has(id)).map((id) => ({
    id,
    lanes: byGroup.get(id) as L[],
  }));
}
