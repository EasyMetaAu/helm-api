// What the Overview's "needs attention" strip and the new-instance checklist show,
// derived as pure functions from data the admin APIs already return (provider
// accounts, API keys, the window's stats). Presentation only: nothing here is stored or
// decides anything. A source that failed to load is passed as `null` and contributes
// nothing, so one failing read never breaks the page.

import type { ApiKeyView } from '$lib/api/keys.js';
import { filtersToSearch, type RangeKey } from '$lib/requests-filters.js';

export interface OAuthAccountInput {
  /** False = the sign-in was rejected; the account needs reconnecting. */
  healthy: boolean;
  /** False = paused out of rotation by the operator. */
  schedulable: boolean;
  /** Epoch ms until which the upstream says the account is usage-limited. */
  usageLimitedUntilMs: number | null;
}

export interface KeyAccountInput {
  enabled: boolean;
  state: 'ready' | 'cooldown' | 'quota_exhausted' | 'invalid';
}

export interface AttentionInput {
  nowMs: number;
  oauthAccounts: OAuthAccountInput[] | null;
  keyAccounts: KeyAccountInput[] | null;
  /** Connections that serve without a pool account (key-free, environment key): normal when listed. */
  readyConnections?: number | null;
  keys: Pick<ApiKeyView, 'key_id' | 'disabled' | 'suspended' | 'weekly_budget'>[] | null;
  requests: number;
  errors: number;
}

export type AttentionKind = 'accounts' | 'errors' | 'keys';

export interface AttentionItem {
  kind: AttentionKind;
  count: number;
  tone: 'warning' | 'danger';
  /** Error share in percent (errors item only). */
  ratePct?: number;
  /** Path inside the admin app (no base path). */
  href: string;
}

export interface AttentionSummary {
  items: AttentionItem[];
  /** Accounts that are ready for traffic; null when no account source loaded. */
  healthyAccounts: number | null;
  /** Share of failed requests in the window; null when there was no traffic. */
  errorRatePct: number | null;
  /** Nothing needs attention. */
  calm: boolean;
}

// A failure share at or above this reads as an incident, below it as noise to check.
const ERROR_DANGER_RATE_PCT = 5;

type AccountGroup = 'ok' | 'attention' | 'paused';

// Same order as the Providers page: a rejected sign-in or an active usage limit needs
// attention even on a paused account's behalf; only then does "paused" apply.
function oauthGroup(a: OAuthAccountInput, nowMs: number): AccountGroup {
  if (!a.healthy) return 'attention';
  if (a.usageLimitedUntilMs !== null && a.usageLimitedUntilMs > nowMs) return 'attention';
  return a.schedulable ? 'ok' : 'paused';
}

function keyAccountGroup(a: KeyAccountInput): AccountGroup {
  if (!a.enabled) return 'paused';
  return a.state === 'ready' ? 'ok' : 'attention';
}

function overBudget(key: AttentionInput['keys'] extends (infer K)[] | null ? K : never): boolean {
  if (key.disabled || key.suspended) return false;
  const w = key.weekly_budget;
  if (!w) return false;
  return [w.requests, w.tokens, w.spend_usd].some((dim) => dim !== null && dim.remaining <= 0);
}

export function deriveAttention(
  input: AttentionInput,
  window: { range?: RangeKey; startDate?: string; endDate?: string } = {},
): AttentionSummary {
  const groups: AccountGroup[] = [
    ...(input.oauthAccounts ?? []).map((a) => oauthGroup(a, input.nowMs)),
    ...(input.keyAccounts ?? []).map(keyAccountGroup),
  ];
  const sourceLoaded =
    input.oauthAccounts !== null || input.keyAccounts !== null || input.readyConnections != null;
  const attentionAccounts = groups.filter((g) => g === 'attention').length;
  const healthyAccounts = sourceLoaded
    ? groups.filter((g) => g === 'ok').length + (input.readyConnections ?? 0)
    : null;

  const errorRatePct = input.requests > 0 ? (input.errors / input.requests) * 100 : null;
  const overBudgetKeys = (input.keys ?? []).filter(overBudget).length;

  const items: AttentionItem[] = [];
  if (attentionAccounts > 0) {
    items.push({
      kind: 'accounts',
      count: attentionAccounts,
      tone: 'warning',
      href: '/providers?status=attention',
    });
  }
  if (input.errors > 0 && errorRatePct !== null) {
    const search = filtersToSearch({ range: window.range ?? 'today', ...window, status: 'error' });
    items.push({
      kind: 'errors',
      count: input.errors,
      ratePct: errorRatePct,
      tone: errorRatePct >= ERROR_DANGER_RATE_PCT ? 'danger' : 'warning',
      href: `/requests${search ? `?${search}` : ''}`,
    });
  }
  if (overBudgetKeys > 0) {
    items.push({ kind: 'keys', count: overBudgetKeys, tone: 'warning', href: '/keys' });
  }

  return { items, healthyAccounts, errorRatePct, calm: items.length === 0 };
}

/** Prefix an in-app path with the app's base path (e.g. `/admin`). */
export function attentionHref(base: string, path: string): string {
  return `${base}${path}`;
}

export type OnboardingStepId = 'provider' | 'lanes' | 'key' | 'client';

export interface OnboardingStep {
  id: OnboardingStepId;
  done: boolean;
  href: string;
}

export interface OnboardingInput {
  /** Provider accounts connected (subscription logins, API-key accounts, key-free or environment-key connections). */
  accounts: number | null;
  /** Active keys that are neither the root key nor the internal key. */
  userKeys: number | null;
  /** Requests ever recorded, regardless of the window on screen. */
  requestsEver: number | null;
  /** The operator already opened the Lanes page from this checklist. */
  lanesVisited: boolean;
}

export interface OnboardingState {
  show: boolean;
  steps: OnboardingStep[];
}

export function deriveOnboarding(input: OnboardingInput): OnboardingState {
  const { accounts, userKeys, requestsEver } = input;
  // An unknown source (failed read) never turns the checklist on: it must not nag a
  // working instance just because one request hiccuped.
  const known = accounts !== null && userKeys !== null && requestsEver !== null;
  const hasAccount = (accounts ?? 0) > 0;
  const hasKey = (userKeys ?? 0) > 0;
  const hasTraffic = (requestsEver ?? 0) > 0;
  return {
    show: known && !(hasAccount && hasKey && hasTraffic),
    steps: [
      { id: 'provider', done: hasAccount, href: '/providers' },
      // The default lanes ship configured, so there is nothing to detect: it counts as
      // done once the operator has looked, or once real traffic has been routed.
      { id: 'lanes', done: input.lanesVisited || hasTraffic, href: '/lanes' },
      { id: 'key', done: hasKey, href: '/keys' },
      { id: 'client', done: hasTraffic, href: '/keys?connect=1' },
    ],
  };
}
