// Display labels for the raw enum values the backend stores (request status, who
// decided a route, reasoning effort, key role, memory mode, …). The UI used to print
// these verbatim — `ok`, `rules`, `high`, `degrade`, `passthrough` — which reads as
// leaked internals on a translated screen. The underlying values never change; only
// the text shown does.
//
// Each label here is BOTH the English text AND the i18n key (same convention as
// attempt-codes.ts). Render with `$t(enumLabel('effort', value))`. A value missing
// from a map — e.g. a new backend enum member — falls back to the raw value, so the
// UI degrades to the old behaviour instead of blanking. Identifiers (lane names, model
// ids, provider ids, key prefixes, trace ids) are NOT enums and must stay verbatim.
//
// The strings are also listed in lib/i18n/extraction-anchors.svelte (dynamic `$t(var)`
// is invisible to the extractor) and covered by enum-label-locales.test.ts.
import { SELECTION_LABELS } from '@helm/ui/request-detail/selection';

export const ENUM_LABELS = {
  // Why an account was chosen or ruled out (the account-selection table of a request).
  selectionStrategy: SELECTION_LABELS.strategy,
  selectionReason: SELECTION_LABELS.reason,
  selectionExclusion: SELECTION_LABELS.exclusion,
  // Request outcome badge.
  status: { ok: 'ok', error: 'error', partial: 'partial' },
  // Which classification stage routed the request.
  decidedBy: { rules: 'rules', eval: 'eval', default: 'default', fallback: 'fallback' },
  // Reasoning effort levels (client request, policy/lane override, per-key ceiling).
  effort: {
    none: 'None',
    minimal: 'Minimal',
    low: 'Low',
    medium: 'Medium',
    high: 'High',
    xhigh: 'Extra high',
    max: 'Max',
  },
  // Only the synthetic lane the gateway records for a client-pinned model; every
  // other lane is an operator-chosen identifier and stays verbatim.
  lane: { passthrough: 'Pinned model' },
  memoryMode: { off: 'Off', observe: 'Observe', inject: 'Inject' },
  role: { user: 'Standard key', root: 'Admin key' },
  overBudget: { degrade: 'degrade', reject: 'reject' },
  payloadMode: {
    none: 'Metadata only',
    payload: 'Full payload for every request',
    session: 'Incremental transcript per session',
  },
  // Background memory-queue job type and lifecycle status (memory page).
  memoryJobType: {
    observer: 'Capturing memory',
    reflector: 'Writing summaries',
    decay: 'Forgetting old memory',
    embedding: 'Building search index',
    compactor: 'Compacting history',
  },
  // Fact / reflection lifecycle status (memory page).
  memoryFactStatus: {
    active: 'Active',
    superseded: 'Superseded',
    archived: 'Archived',
    pruned: 'Pruned',
  },
  memoryJobStatus: { pending: 'Queued', running: 'Running', done: 'Done', failed: 'Job failed' },
  complexity: {
    simple: 'Simple',
    medium: 'Medium',
    standard: 'Standard',
    complex: 'Complex',
    reasoning: 'Needs reasoning',
    passthrough: 'Pass-through',
  },
  taskType: {
    passthrough: 'Pass-through',
    chat: 'Chat',
    coding: 'Coding',
    math: 'Math',
    writing: 'Writing',
    extraction: 'Data extraction',
    tool_use: 'Tool use',
    vision: 'Vision',
    web: 'Web',
    data: 'Data',
    security: 'Security',
  },
} as const satisfies Record<string, Record<string, string>>;

export type EnumGroup = keyof typeof ENUM_LABELS;

/** English label / i18n key for `value` in `group`; unknown values pass through; empty → "—". */
export function enumLabel(group: EnumGroup, value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const labels: Record<string, string> = ENUM_LABELS[group];
  return Object.hasOwn(labels, value) ? (labels[value] as string) : value;
}

/** Every distinct label key, for the locale-coverage test. */
export function allEnumLabelKeys(): string[] {
  return [...new Set(Object.values(ENUM_LABELS).flatMap((g) => Object.values(g)))];
}
