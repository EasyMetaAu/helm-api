// How a key's caps read on screen, shared by the keys list (small tags, only for what is
// restricted) and the key page (readable sentences). Pure: the caller passes its translate
// function (`$t`), and every English string used here is also listed in
// lib/i18n/extraction-anchors.svelte so `i18n:sync` keeps it.

import type { ApiKeyView } from '$lib/api/keys.js';
import { durationParts, formatCount, formatTokens, formatUsd } from '$lib/format.js';
import { enumLabel } from '$lib/format/enum-labels.js';

export type Tr = (key: string, vars?: Record<string, string | number | undefined>) => string;

export interface KeyTag {
  id: string;
  label: string;
  /** One plain sentence shown on hover / focus. */
  title?: string;
  /** A permission the key has (not a restriction on it): drawn muted and outlined, no fill. */
  quiet?: boolean;
}

/** The system-wide per-minute limits a key without its own value follows. */
export interface RateDefaults {
  enabled: boolean;
  rpm: number;
  tpm: number;
}

/** A stored limit for display: compacted number, 0 = unlimited, null = the system default. */
export function limitLabel(v: number | null, tr: Tr): string {
  if (v === null) return tr('Follows system default');
  return v === 0 ? tr('Unlimited') : formatCount(v);
}

/** What a key without its own per-minute value is held to: null = unknown, 0 = unlimited. */
function systemLimit(defaults: RateDefaults | null, value: number | undefined): number | null {
  // Switched off means nothing is enforced, whatever the stored default number says.
  if (defaults === null || value === undefined) return null;
  return defaults.enabled ? value : 0;
}

export type LimitId = 'rpm' | 'tpm' | 'concurrency' | 'effort' | 'budget';
export interface LimitRow {
  id: LimitId;
  label: string;
  value: string;
}
export interface LimitSummary {
  /** The limits that actually shape this key; the rest are in `sentence`. */
  rows: LimitRow[];
  /** One sentence for the limits that are left at their default; null when every one shows. */
  sentence: string | null;
}

/**
 * The key page's limits. A limit shows as a row only when it changes something: the key
 * sets it, or it follows a system default that is a real number. Limits that follow an
 * unlimited (or unknown) system default collapse into one sentence, so an open key does
 * not read as five rows of "unlimited" and a restricted key looks different at a glance.
 */
export function limitSummary(key: ApiKeyView, defaults: RateDefaults | null, tr: Tr): LimitSummary {
  const rows: LimitRow[] = [];
  const perMinute = (
    id: 'rpm' | 'tpm',
    label: string,
    own: number | null,
    system: number | undefined,
  ): void => {
    if (own !== null) {
      rows.push({ id, label, value: limitLabel(own, tr) });
      return;
    }
    const inherited = systemLimit(defaults, system);
    if (inherited !== null && inherited !== 0) {
      rows.push({
        id,
        label,
        value: `${tr('Follows system default')} (${limitLabel(inherited, tr)})`,
      });
    }
  };
  perMinute('rpm', tr('Requests per minute'), key.rate_limit_rpm, defaults?.rpm);
  perMinute('tpm', tr('Tokens per minute'), key.rate_limit_tpm, defaults?.tpm);
  if (key.concurrency_limit !== null) {
    rows.push({
      id: 'concurrency',
      label: tr('Concurrency'),
      value: String(key.concurrency_limit),
    });
  }
  if (key.max_reasoning_effort) {
    rows.push({
      id: 'effort',
      label: tr('Max reasoning effort'),
      value: tr(enumLabel('effort', key.max_reasoning_effort)),
    });
  }
  const budget = budgetParts(key, tr);
  if (budget.length > 0)
    rows.push({ id: 'budget', label: tr('Budget'), value: budget.join(' · ') });

  const sentence =
    rows.length === 0
      ? tr('All limits follow the system default (unlimited).')
      : rows.length < 5
        ? tr('The other limits follow the system default (unlimited).')
        : null;
  return { rows, sentence };
}

/** A budget window coarsened to its largest sensible unit ("1h", "30d"), never raw seconds. */
export function windowText(seconds: number): string {
  const p = durationParts(seconds * 1000);
  if (p.unit === 'dh') return p.h > 0 ? `${p.d}d ${p.h}h` : `${p.d}d`;
  if (p.unit === 'hm') return p.m > 0 ? `${p.h}h ${p.m}m` : `${p.h}h`;
  return `${p.m}m`;
}

/** The budget dimensions that have a cap, plus the window; empty = no budget at all. */
export function budgetParts(key: ApiKeyView, tr: Tr): string[] {
  const parts: string[] = [];
  if (key.budget_requests !== null) parts.push(`${formatCount(key.budget_requests)} req`);
  if (key.budget_tokens !== null) parts.push(`${formatTokens(key.budget_tokens)} ${tr('tok')}`);
  if (key.budget_spend_usd !== null) parts.push(formatUsd(key.budget_spend_usd));
  // The window only matters once a cap exists.
  if (parts.length > 0 && key.budget_weekly_anchor != null) {
    parts.push(tr('Every 7 days'));
  } else if (parts.length > 0 && key.budget_window_seconds !== null) {
    parts.push(windowText(key.budget_window_seconds));
  }
  return parts;
}

/** What happens to a key that is over its budget, as one plain phrase. */
export function overBudgetText(key: ApiKeyView, tr: Tr): string {
  return key.budget_weekly_anchor != null || key.over_budget_behavior === 'reject'
    ? tr('Over budget: reject requests')
    : tr('Over budget: switch to {lane}', { lane: key.degrade_lane ?? 'economy' });
}

/** Memory summary, or null while memory is off. */
export function memoryText(key: ApiKeyView, tr: Tr): string | null {
  if (key.memory_mode === 'off') return null;
  const parts = [
    tr(enumLabel('memoryMode', key.memory_mode)),
    key.memory_thread_source === 'auto'
      ? tr('Conversations detected automatically')
      : tr('Conversations from the x-thread-id header'),
  ];
  if (key.memory_project_id)
    parts.push(tr('Project {project}', { project: key.memory_project_id }));
  return parts.join(' · ');
}

/**
 * The small tags for a list row. Only what is restricted (or elevated) appears: an
 * unrestricted key returns [] so the row says nothing instead of repeating "no limit".
 */
export function restrictionTags(key: ApiKeyView, tr: Tr): KeyTag[] {
  const tags: KeyTag[] = [];
  if (key.allowed_lanes !== null) {
    tags.push({
      id: 'lanes',
      label: tr('Lanes: {lanes}', {
        lanes: key.allowed_lanes.length === 0 ? tr('None') : key.allowed_lanes.join(', '),
      }),
    });
  }
  if (key.allow_custom_model) {
    tags.push({
      id: 'any-model',
      label: tr('Can use any model directly'),
      title: tr('Requests can name any model directly instead of going through a lane.'),
      quiet: true,
    });
  }
  if (key.allow_fast_mode) tags.push({ id: 'fast-mode', label: tr('Fast mode') });
  const budget = budgetParts(key, tr);
  if (budget.length > 0) {
    tags.push({
      id: 'budget',
      label: tr('Budget: {parts}', { parts: budget.join(' · ') }),
      title: overBudgetText(key, tr),
    });
  }
  if (key.rate_limit_rpm !== null)
    tags.push({ id: 'rpm', label: `${limitLabel(key.rate_limit_rpm, tr)} RPM` });
  if (key.rate_limit_tpm !== null)
    tags.push({ id: 'tpm', label: `${limitLabel(key.rate_limit_tpm, tr)} TPM` });
  if (key.concurrency_limit !== null)
    tags.push({
      id: 'concurrency',
      label: tr('{n} concurrent', { n: key.concurrency_limit }),
    });
  if (key.max_reasoning_effort) {
    tags.push({
      id: 'effort',
      label: tr('effort ≤ {e}', { e: tr(enumLabel('effort', key.max_reasoning_effort)) }),
    });
  }
  // The list tag is short: the mode only. The key page spells out the rest.
  if (key.memory_mode !== 'off') {
    tags.push({
      id: 'memory',
      label: tr('Memory: {mode}', { mode: tr(enumLabel('memoryMode', key.memory_mode)) }),
      title: memoryText(key, tr) ?? undefined,
    });
  }
  return tags;
}

const IDENTITY: Tr = (key) => key;

/** True when `restrictionTags` would show anything (drives whether the list needs the column). */
export function hasRestrictions(key: ApiKeyView): boolean {
  return restrictionTags(key, IDENTITY).length > 0;
}
