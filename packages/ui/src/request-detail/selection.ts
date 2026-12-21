// Plain-words view of "why this account?" for a request's detail page, plus the reason
// Retry is unavailable. Pure: both apps pass their own translator and account naming (the
// admin shows the account or a privacy alias, the portal shows a pseudonym), and nothing is
// recomputed; it only words what the gateway recorded.
//
// Each label is BOTH the English text and the i18n key (the same convention as the apps'
// enum labels). The apps spread `SELECTION_LABELS` into their `ENUM_LABELS` and list the
// strings in their extraction anchors, so every locale translates them.

export const SELECTION_LABELS = {
  strategy: {
    balanced: 'Balanced use',
    manual_priority: 'Manual priority order',
    low_risk: 'Lowest risk first',
    use_expiring: 'Use quota that expires soonest',
    fastest: 'Fastest first',
  },
  reason: {
    sticky_hit: 'Kept the account this conversation already used',
    hash_assign: 'Spread across accounts by session',
    lru: 'Least recently used account',
    strategy: 'Picked by the account strategy',
  },
  exclusion: {
    disabled: 'Turned off',
    unsupported_model: 'Does not offer this model',
    quota_limit: 'Quota used up',
    cooldown: 'Cooling down after an error',
    already_tried: 'Already tried for this request',
    identity_pin: 'The conversation belongs to another account',
    capacity: 'Busy with other requests',
    priority: 'Lower priority than the chosen account',
    credit_tier: 'Paid credits are a last resort',
  },
} as const satisfies Record<string, Record<string, string>>;

export type SelectionLabelGroup = keyof typeof SELECTION_LABELS;

/** English label / i18n key for a recorded code; an unknown code passes through (never blank). */
export function selectionLabel(group: SelectionLabelGroup, value: string): string {
  const labels: Record<string, string> = SELECTION_LABELS[group];
  return Object.hasOwn(labels, value) ? (labels[value] as string) : value;
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;

export interface SelectionCandidateLike {
  account: string;
  selected: boolean;
  exclusion: string | null;
  quota_fresh: boolean;
  quota_pressure: number | null;
  ttft_ms: number | null;
}

export interface SelectionLike {
  strategy: string;
  reason: string;
  omitted_candidates: number;
  candidates: readonly SelectionCandidateLike[];
}

/** One sentence: what decided the account, and which strategy was set. */
export function describeSelection(
  selection: Pick<SelectionLike, 'strategy' | 'reason'>,
  t: Translate,
): string {
  const strategy = t(selectionLabel('strategy', selection.strategy));
  if (selection.reason === 'strategy') {
    return t('Account choice: by strategy, {strategy}', { strategy });
  }
  return t('Account choice: {reason} (strategy: {strategy})', {
    reason: t(selectionLabel('reason', selection.reason)),
    strategy,
  });
}

export interface SelectionRow {
  /** Position in the recorded list, for a stable key. */
  key: string;
  account: string;
  /** Hover text with the full identity, when the viewer may see it. */
  title?: string;
  selected: boolean;
  /** An account that could not be used (not the chosen one, with a recorded exclusion). */
  muted: boolean;
  /** "Selected", "Eligible", or the exclusion in words. */
  result: string;
  /** Quota used in percent, only when the reading is fresh and known. */
  quota: number | null;
  /** First-output time ("2300 ms"), null when not measured. */
  ttft: string | null;
}

/** The comparison table's rows: the chosen account first, the rest in their recorded order. */
export function selectionRows(
  selection: Pick<SelectionLike, 'candidates'>,
  deps: {
    t: Translate;
    accountLabel: (account: string) => string;
    accountTitle?: (account: string) => string | undefined;
  },
): SelectionRow[] {
  const rows = selection.candidates.map((c, index): SelectionRow => {
    const muted = !c.selected && c.exclusion !== null;
    const title = deps.accountTitle?.(c.account);
    return {
      key: `${index}:${c.account}`,
      account: deps.accountLabel(c.account),
      ...(title ? { title } : {}),
      selected: c.selected,
      muted,
      result: c.selected
        ? deps.t('Selected')
        : c.exclusion !== null
          ? deps.t(selectionLabel('exclusion', c.exclusion))
          : deps.t('Eligible'),
      quota: c.quota_fresh && c.quota_pressure !== null ? c.quota_pressure : null,
      ttft: c.ttft_ms === null ? null : `${Math.round(c.ttft_ms)} ms`,
    };
  });
  return [...rows.filter((r) => r.selected), ...rows.filter((r) => !r.selected)];
}

export interface RetryPayloadLike {
  captured: boolean;
  exact?: boolean;
  source?: string;
  parts?: { request?: boolean };
}

/**
 * Why Retry is unavailable, or null when it is allowed. Only the original captured body is
 * safe to re-send, so a body rebuilt from the session never qualifies; and a missing or
 * failed metadata read counts as "nothing saved" (the page cannot tell the two apart).
 */
export function retryBlockedReason(
  payload: RetryPayloadLike | null | undefined,
): 'recovered' | 'not_saved' | null {
  if (!payload || payload.captured !== true) return 'not_saved';
  if (payload.exact !== true) return payload.source === 'session' ? 'recovered' : 'not_saved';
  if (payload.parts && payload.parts.request !== true) return 'not_saved';
  return null;
}
