import type { AttemptErrorDetail, ServingAccountView } from '$lib/api/requests.js';

import { accountAlias } from '$lib/account-privacy.js';

export function servingAccountLabel(account: ServingAccountView, privacy: boolean): string {
  if (privacy) return `#${accountAlias(account.provider_id, account.account)}`;
  return account.kind === 'api_key' ? (account.label ?? '—') : account.account;
}

export function isCodexCreditPromoRestriction(detail: AttemptErrorDetail | null): boolean {
  const raw = detail?.provider_raw;
  if (raw === null || typeof raw !== 'object') return false;
  const error = (raw as Record<string, unknown>).error;
  return (
    error !== null &&
    typeof error === 'object' &&
    (error as Record<string, unknown>).code === 'codex_byok_restricted_by_api_credit_promo'
  );
}
