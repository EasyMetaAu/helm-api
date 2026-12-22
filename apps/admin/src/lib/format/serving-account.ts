import type { ServingAccountView } from '$lib/api/requests.js';

import { accountAlias } from '$lib/account-privacy.js';

export function servingAccountLabel(account: ServingAccountView, privacy: boolean): string {
  if (privacy) return `#${accountAlias(account.provider_id, account.account)}`;
  return account.kind === 'api_key' ? (account.label ?? '—') : account.account;
}
