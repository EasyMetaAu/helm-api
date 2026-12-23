// The reads behind the Overview's attention strip and new-instance checklist. Every one
// is an existing admin read-only endpoint, started together; a failure of any of them
// becomes `null` for that source and never rejects the others (the dashboard itself must
// not break because the providers list hiccuped).

import { listKeys, type ApiKeyView } from '$lib/api/keys.js';
import { getOAuthOverview } from '$lib/api/oauth.js';
import { listRequests } from '$lib/api/requests.js';
import type { KeyAccountInput, OAuthAccountInput } from '$lib/overview-attention.js';

export interface OverviewSources {
  oauthAccounts: OAuthAccountInput[] | null;
  keyAccounts: KeyAccountInput[] | null;
  keys: ApiKeyView[] | null;
  /** Connected provider accounts (null = cannot tell). */
  accounts: number | null;
  /** Connections that serve with no pool account of their own (key-free, or an environment key). */
  readyConnections: number | null;
  /** Active client keys: not root, not the internal key, not revoked. */
  userKeys: number | null;
  /** Requests ever recorded (null = cannot tell). */
  requestsEver: number | null;
}

const INTERNAL_KEY_ID = 'k_internal';

async function soft<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch {
    return null;
  }
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.json();
}

type Row = Record<string, unknown>;
const rows = (value: unknown): Row[] => (Array.isArray(value) ? (value as Row[]) : []);

export async function loadOverviewSources(opts: {
  /** Requests in the window already on screen; non-zero means traffic exists. */
  requestsInWindow: number;
}): Promise<OverviewSources> {
  const [overview, pools, connections, keys, ever] = await Promise.all([
    soft(getOAuthOverview),
    soft(() => getJson('/admin/api/api-key-pools')),
    soft(() => getJson('/admin/api/providers')),
    soft(listKeys),
    // The all-time count walks the whole table, so it is only worth asking when the
    // window shows nothing.
    opts.requestsInWindow > 0
      ? Promise.resolve(opts.requestsInWindow)
      : soft(async () => (await listRequests({ pageSize: 1 })).total),
  ]);

  const limitedUntil = new Map<string, number>();
  for (const q of overview?.quota ?? []) {
    if (q.usageLimitedUntilMs != null)
      limitedUntil.set(`${q.providerId}/${q.account}`, q.usageLimitedUntilMs);
  }
  const oauthAccounts: OAuthAccountInput[] | null = overview
    ? overview.providers.flatMap((provider) =>
        provider.accounts.map((a) => ({
          healthy: a.healthy,
          schedulable: a.schedulable,
          usageLimitedUntilMs: limitedUntil.get(`${provider.id}/${a.account}`) ?? null,
        })),
      )
    : null;

  const keyAccounts: KeyAccountInput[] | null = pools
    ? rows((pools as Row).pools).flatMap((pool) =>
        rows(pool.accounts).map((a) => ({
          enabled: a.enabled === true,
          state: a.state as KeyAccountInput['state'],
        })),
      )
    : null;

  // Connections with no pool account of their own that can still serve: key-free ones, and
  // those whose key comes from the environment (config-file deployments). One whose pool
  // already holds accounts is counted through those accounts, so it is not counted twice.
  const pooled = new Set(
    rows((pools as Row | null)?.pools)
      .filter((pool) => rows(pool.accounts).length > 0)
      .map((pool) => pool.id),
  );
  // Connections that share one key are one account, as on the Providers page.
  const readyConnections: number | null = connections
    ? new Set(
        rows((connections as Row).providers)
          .filter(
            (p) =>
              (p.keyless === true || p.legacyCredentialAvailable === true) && !pooled.has(p.poolId),
          )
          .map((p) => (p.keyless === true ? `keyless:${p.id}` : `key:${p.poolId}`)),
      ).size
    : null;

  const counts = [oauthAccounts?.length ?? null, keyAccounts?.length ?? null, readyConnections];
  const known = counts.filter((n): n is number => n !== null);
  const total = known.reduce((sum, n) => sum + n, 0);
  // A positive count is certain even if a source failed; zero is only certain when
  // every source answered.
  const accounts = total > 0 ? total : known.length === counts.length ? 0 : null;

  return {
    oauthAccounts,
    keyAccounts,
    keys,
    accounts,
    readyConnections,
    userKeys: keys
      ? keys.filter((k) => k.role === 'user' && k.key_id !== INTERNAL_KEY_ID && !k.disabled).length
      : null,
    requestsEver: ever,
  };
}
