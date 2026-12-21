import { getUpstreamUsage, getUpstreamUsagePeriods } from '$lib/api/upstream-usage.js';
import { error } from '@sveltejs/kit';
import {
  getOAuthOverview,
  getOAuthQuota,
  getOAuthUsagePeriods,
  type OAuthOverview,
  type OAuthUsagePeriods,
} from '$lib/api/oauth.js';
import type { OAuthQuotaSnapshot } from '$lib/api/oauth.js';
import { accountAlias } from '$lib/account-privacy.js';
import { decodeAccountId } from '$lib/oauth-account-id.js';
import type { PageLoad } from './$types.js';

// Account-detail load (SPA): the page is ABOUT one OAuth subscription account, so an
// undecodable :accountId is a 404. The reset-period rollup and the live quota
// snapshot are both SUPPLEMENTARY observability that fail SOFT (empty periods / no
// quota) rather than erroring the page — same fail-open posture as the providers list.

export interface AccountDetailData {
  source?: string;
  providerId: string;
  account: string;
  periods: OAuthUsagePeriods;
  // The account's latest quota snapshot (usedPercent / resetsAtMs per window), or
  // null when none is cached. Drives the current-period Used% and reset countdown.
  quota: OAuthQuotaSnapshot | null;
  // The account's row in this Helm's own connection list (settings, models, proxy), or
  // null for a remote account or when the list could not be read — it only adds the
  // Models and Settings tabs, so it fails soft like the rest of the supplementary data.
  overview?: OAuthOverview | null;
}

export const load: PageLoad = async ({ params, url }): Promise<AccountDetailData> => {
  const remote = url?.searchParams.get('source') === 'upstream';
  const privateId = /^private-([A-Z0-9]{7})$/.exec(params.accountId)?.[1];
  let decoded = decodeAccountId(params.accountId);
  if (!privateId && !decoded) error(404, 'Unknown account');

  const snapshot = remote
    ? getUpstreamUsage().then(
        (result) => {
          if (!result.configured) error(503, 'Upstream usage is not configured');
          return result;
        },
        () => error(503, 'Upstream usage history is unavailable'),
      )
    : null;

  if (privateId) {
    const providers = snapshot
      ? (await snapshot).snapshot.providers
      : (await getOAuthOverview()).providers;
    const matches = providers.flatMap((provider) =>
      provider.accounts
        .filter((row) => accountAlias(provider.id, row.account) === privateId)
        .map((row) => ({ providerId: provider.id, account: row.account })),
    );
    decoded = matches.length === 1 ? matches[0] : null;
  }
  if (!decoded) error(404, 'Unknown account');
  const { providerId, account } = decoded;
  if (snapshot) {
    const [upstream, periods] = await Promise.all([
      snapshot,
      getUpstreamUsagePeriods(providerId, account).catch(() =>
        error(503, 'Upstream usage history is unavailable'),
      ),
    ]);
    const quota =
      upstream.snapshot.quota.find(
        (row) => row.providerId === providerId && row.account === account,
      ) ?? null;
    return { source: upstream.source, providerId, account, periods, quota };
  }

  const [periods, allQuota, overview] = await Promise.all([
    getOAuthUsagePeriods(providerId, account),
    getOAuthQuota(),
    getOAuthOverview().catch(() => null),
  ]);
  const quota = allQuota.find((q) => q.providerId === providerId && q.account === account) ?? null;

  return { providerId, account, periods, quota, overview };
};
