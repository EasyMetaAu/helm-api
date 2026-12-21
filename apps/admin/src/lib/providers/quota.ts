// Pure quota helpers shared by the providers list and the account home page. Nothing
// here translates text, so the same rules (when is an account "limited", when may a
// Codex reset credit be spent) apply on both pages and stay unit-testable.
import { isCodexQuotaWindowPlaceholder, selectCodexAccountWeeklyQuotaWindows } from '@helm/shared';
import type { OAuthQuotaSnapshot, OAuthQuotaWindow } from '$lib/api/oauth.js';

export const ACTIVE_LIMIT_RECOVERY_THRESHOLD = 95;
export const CODEX_RESET_MIN_WEEKLY_USED_PERCENT = 90;

export function isAccountWideQuotaWindow(w: OAuthQuotaWindow): boolean {
  if (w.limitId !== undefined && w.limitId !== 'codex') return false;
  return !w.key.startsWith('7d-');
}

export function activeRecoveryWindow(
  windows: OAuthQuotaWindow[],
  now: number,
  threshold: number,
): OAuthQuotaWindow | null {
  let chosen: OAuthQuotaWindow | null = null;
  for (const w of windows) {
    if (!isAccountWideQuotaWindow(w)) continue;
    if (w.usedPercent < threshold || w.resetsAtMs == null || w.resetsAtMs <= now) {
      continue;
    }
    if (chosen == null || w.resetsAtMs < (chosen.resetsAtMs ?? Number.POSITIVE_INFINITY)) {
      chosen = w;
    }
  }
  return chosen;
}

export type UsageLimitStatus = {
  untilMs: number;
  label: string | null;
  retryable: boolean;
};

// Is this account auto-parked by a usage limit right now? Prefer the nearest
// near-full quota window over the short generic 429 fallback, so an upstream 5h
// limit reported as 98-99% still shows the real reset instead of "0m". The row
// action is retryable only when no active upstream quota window explains the park.
// `labelOf` turns the explaining window into display text (the caller owns i18n).
export function usageLimitStatus(
  q: OAuthQuotaSnapshot | undefined,
  allowLocalRetry: boolean,
  labelOf: (window: OAuthQuotaWindow) => string,
): UsageLimitStatus | null {
  const now = Date.now();
  let untilMs =
    q?.usageLimitedUntilMs != null && q.usageLimitedUntilMs > now ? q.usageLimitedUntilMs : null;
  const recoveryWindow = activeRecoveryWindow(
    q?.windows ?? [],
    now,
    untilMs == null ? 100 : ACTIVE_LIMIT_RECOVERY_THRESHOLD,
  );
  if (recoveryWindow?.resetsAtMs != null) {
    untilMs = recoveryWindow.resetsAtMs;
    return { untilMs, label: labelOf(recoveryWindow), retryable: false };
  }
  if (untilMs != null && !allowLocalRetry && q?.windows.some(isAccountWideQuotaWindow)) {
    return null;
  }
  return untilMs == null ? null : { untilMs, label: null, retryable: allowLocalRetry };
}

export function codexWeeklyUsedPercent(q: OAuthQuotaSnapshot | undefined): number | null {
  const weekly = selectCodexAccountWeeklyQuotaWindows(q?.windows ?? [])
    .map((w) => w.usedPercent)
    .filter((pct) => Number.isFinite(pct));
  return weekly && weekly.length > 0 ? Math.max(...weekly) : null;
}

export function canUseCodexResetCredit(
  q: OAuthQuotaSnapshot | undefined,
  credits: number | null,
): boolean {
  return (
    credits != null &&
    credits > 0 &&
    (q?.rateLimitReachedType == null || q.rateLimitReachedType === 'rate_limit_reached') &&
    (codexWeeklyUsedPercent(q) ?? -1) >= CODEX_RESET_MIN_WEEKLY_USED_PERCENT
  );
}

function isRetiredCodexLimit(
  limitId: string | undefined,
  limitName: string | null | undefined,
): boolean {
  if (limitId?.trim().toLowerCase() === 'codex_spark') return true;
  const normalizedName = limitName?.trim().toLowerCase().replaceAll('_', '-');
  return normalizedName?.endsWith('-codex-spark') === true;
}

export function activeCodexQuota(
  quota: OAuthQuotaSnapshot | undefined,
): OAuthQuotaSnapshot | undefined {
  if (!quota) return undefined;
  return {
    ...quota,
    windows: quota.windows.filter(
      (window) =>
        !isRetiredCodexLimit(window.limitId, window.limitName) &&
        !isCodexQuotaWindowPlaceholder(window, quota.capturedAt),
    ),
    additionalLimits: quota.additionalLimits?.filter(
      (limit) => !isRetiredCodexLimit(limit.limitId, limit.limitName),
    ),
  };
}
