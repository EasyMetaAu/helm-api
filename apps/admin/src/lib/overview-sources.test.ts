import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getOAuthOverview: vi.fn(),
  listKeys: vi.fn(),
  listRequests: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock('$lib/api/oauth.js', () => ({ getOAuthOverview: mocks.getOAuthOverview }));
vi.mock('$lib/api/keys.js', () => ({ listKeys: mocks.listKeys }));
vi.mock('$lib/api/requests.js', () => ({ listRequests: mocks.listRequests }));

import { loadOverviewSources } from './overview-sources.js';

const NOW = 1_800_000_000_000;

function overview(accounts: Array<Record<string, unknown>> = [], quota: unknown[] = []) {
  return {
    providers: [{ id: 'openai-codex', name: 'Codex', accounts }],
    quota,
  };
}
const account = (o: Record<string, unknown> = {}) => ({
  account: 'a1',
  healthy: true,
  schedulable: true,
  ...o,
});
const pools = (accounts: unknown[]) => ({ pools: [{ id: 'p', accounts }] });
const connections = (list: unknown[]) => ({ configured: true, providers: list });

function respond(map: Record<string, unknown | Error>) {
  mocks.fetch.mockImplementation(async (url: string) => {
    const hit = Object.entries(map).find(([key]) => url.includes(key));
    if (!hit || hit[1] instanceof Error) throw hit?.[1] ?? new Error('unmocked');
    return { ok: true, json: async () => hit[1] };
  });
}

beforeEach(() => {
  vi.stubGlobal('fetch', mocks.fetch);
  mocks.getOAuthOverview.mockReset().mockResolvedValue(overview([account()]));
  mocks.listKeys.mockReset().mockResolvedValue([]);
  mocks.listRequests.mockReset().mockResolvedValue({ items: [], total: 0 });
  mocks.fetch.mockReset();
  respond({
    'api-key-pools': pools([{ id: 'k1', enabled: true, state: 'ready' }]),
    '/admin/api/providers': connections([]),
  });
});

describe('loadOverviewSources', () => {
  it('maps subscription accounts with their usage limit, and API-key accounts with their state', async () => {
    mocks.getOAuthOverview.mockResolvedValue(
      overview(
        [account(), account({ account: 'a2', healthy: false })],
        [{ providerId: 'openai-codex', account: 'a1', usageLimitedUntilMs: NOW + 5 }],
      ),
    );
    const s = await loadOverviewSources({ requestsInWindow: 5 });
    expect(s.oauthAccounts).toEqual([
      { healthy: true, schedulable: true, usageLimitedUntilMs: NOW + 5 },
      { healthy: false, schedulable: true, usageLimitedUntilMs: null },
    ]);
    expect(s.keyAccounts).toEqual([{ enabled: true, state: 'ready' }]);
  });

  it('counts subscription, API-key and key-free connections as connected accounts', async () => {
    respond({
      'api-key-pools': pools([{ id: 'k1', enabled: true, state: 'ready' }]),
      '/admin/api/providers': connections([
        { id: 'local', keyless: true },
        { id: 'remote', keyless: false },
      ]),
    });
    const s = await loadOverviewSources({ requestsInWindow: 5 });
    expect(s.accounts).toBe(1 + 1 + 1);
  });

  it('counts a provider whose key comes from the environment, but not one without a key', async () => {
    mocks.getOAuthOverview.mockResolvedValue(overview([]));
    const env = (available: boolean) => ({
      id: 'env',
      keyless: false,
      legacyCredentialAvailable: available,
    });
    respond({ 'api-key-pools': pools([]), '/admin/api/providers': connections([env(true)]) });
    expect((await loadOverviewSources({ requestsInWindow: 5 })).accounts).toBe(1);
    respond({ 'api-key-pools': pools([]), '/admin/api/providers': connections([env(false)]) });
    expect((await loadOverviewSources({ requestsInWindow: 5 })).accounts).toBe(0);
  });

  it('reports the ready connections (key-free or environment key, no pool account of their own) apart', async () => {
    mocks.getOAuthOverview.mockResolvedValue(overview([]));
    const conn = (id: string, over: Record<string, unknown>) => ({
      id,
      keyless: false,
      legacyCredentialAvailable: false,
      poolId: id,
      ...over,
    });
    respond({
      'api-key-pools': {
        pools: [
          { id: 'backed', accounts: [{ id: 'k1', enabled: true, state: 'ready' }] },
          { id: 'env', accounts: [] },
        ],
      },
      '/admin/api/providers': connections([
        conn('env', { legacyCredentialAvailable: true }),
        conn('env-fast', { legacyCredentialAvailable: true, poolId: 'env' }),
        conn('free', { keyless: true }),
        conn('backed', { legacyCredentialAvailable: true }),
        conn('none', {}),
      ]),
    });
    const s = await loadOverviewSources({ requestsInWindow: 5 });
    // env (its two connections share one key, one account) + free; "backed" already counts through its pool account; "none" has no key.
    expect(s.readyConnections).toBe(2);
  });

  it('counts only active client keys (not root, not the internal key, not revoked)', async () => {
    mocks.listKeys.mockResolvedValue([
      { key_id: 'k_root', role: 'root', disabled: false },
      { key_id: 'k_internal', role: 'user', disabled: false },
      { key_id: 'k_old', role: 'user', disabled: true },
      { key_id: 'k_app', role: 'user', disabled: false },
    ]);
    expect((await loadOverviewSources({ requestsInWindow: 5 })).userKeys).toBe(1);
  });

  it('skips the all-time request count when the window already shows traffic', async () => {
    const s = await loadOverviewSources({ requestsInWindow: 12 });
    expect(mocks.listRequests).not.toHaveBeenCalled();
    expect(s.requestsEver).toBe(12);
  });

  it('asks for the all-time total only when the window is empty', async () => {
    mocks.listRequests.mockResolvedValue({ items: [], total: 40 });
    const s = await loadOverviewSources({ requestsInWindow: 0 });
    expect(mocks.listRequests).toHaveBeenCalledWith({ pageSize: 1 });
    expect(s.requestsEver).toBe(40);
  });

  it('a failing source becomes null and never rejects the rest', async () => {
    mocks.getOAuthOverview.mockRejectedValue(new Error('down'));
    mocks.listKeys.mockRejectedValue(new Error('down'));
    mocks.listRequests.mockRejectedValue(new Error('down'));
    respond({ 'api-key-pools': new Error('down'), '/admin/api/providers': new Error('down') });
    const s = await loadOverviewSources({ requestsInWindow: 0 });
    expect(s).toEqual({
      oauthAccounts: null,
      keyAccounts: null,
      keys: null,
      accounts: null,
      readyConnections: null,
      userKeys: null,
      requestsEver: null,
    });
  });

  it('knows there are accounts even if another account source failed, but not that there are none', async () => {
    respond({ 'api-key-pools': new Error('down'), '/admin/api/providers': connections([]) });
    expect((await loadOverviewSources({ requestsInWindow: 1 })).accounts).toBe(1);
    mocks.getOAuthOverview.mockResolvedValue(overview([]));
    expect((await loadOverviewSources({ requestsInWindow: 1 })).accounts).toBeNull();
  });
});
