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

/**
 * One per-minute limit for the key page. A key value reads as itself (0 = unlimited);
 * no value follows the system default, shown with its real value when the settings are known.
 */
function perMinute(v: number | null, system: number | null, tr: Tr): string {
  if (v !== null) return limitLabel(v, tr);
  const base = tr('Follows system default');
  return system === null ? base : `${base} (${limitLabel(system, tr)})`;
}

/** "RPM: … · TPM: …" with the system default spelled out. */
export function rateLimitText(
  rpm: number | null,
  tpm: number | null,
  defaults: RateDefaults | null,
  tr: Tr,
): string {
  // Switched off means nothing is enforced, whatever the stored default number says.
  const system = (value: number | undefined): number | null =>
    defaults === null || value === undefined ? null : defaults.enabled ? value : 0;
  return `${tr('RPM')}: ${perMinute(rpm, system(defaults?.rpm), tr)} · ${tr('TPM')}: ${perMinute(tpm, system(defaults?.tpm), tr)}`;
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
  const parts = [tr(enumLabel('memoryMode', key.memory_mode))];
  if (key.memory_thread_source === 'auto') parts.push(tr('auto thread'));
  if (key.memory_project_id) parts.push(key.memory_project_id);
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
  const memory = memoryText(key, tr);
  if (memory) tags.push({ id: 'memory', label: `${tr('Memory')}: ${memory}` });
  return tags;
}

const IDENTITY: Tr = (key) => key;

/** True when `restrictionTags` would show anything (drives whether the list needs the column). */
export function hasRestrictions(key: ApiKeyView): boolean {
  return restrictionTags(key, IDENTITY).length > 0;
}
