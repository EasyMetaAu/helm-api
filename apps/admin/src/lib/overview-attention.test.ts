import { describe, expect, it } from 'vitest';
import {
  attentionHref,
  deriveAttention,
  deriveOnboarding,
  type AttentionInput,
} from './overview-attention.js';

const NOW = 1_800_000_000_000;

function input(overrides: Partial<AttentionInput> = {}): AttentionInput {
  return {
    nowMs: NOW,
    oauthAccounts: [],
    keyAccounts: [],
    keys: [],
    requests: 1000,
    errors: 0,
    ...overrides,
  };
}

const oauth = (o: Partial<NonNullable<AttentionInput['oauthAccounts']>[number]> = {}) => ({
  healthy: true,
  schedulable: true,
  usageLimitedUntilMs: null,
  ...o,
});

describe('deriveAttention: accounts', () => {
  it('counts subscription accounts that need sign-in or are usage-limited, like the Providers page', () => {
    const r = deriveAttention(
      input({
        oauthAccounts: [
          oauth(),
          oauth({ healthy: false }),
          oauth({ usageLimitedUntilMs: NOW + 60_000 }),
          oauth({ usageLimitedUntilMs: NOW - 1 }), // limit already over
        ],
      }),
    );
    expect(r.items.find((i) => i.kind === 'accounts')?.count).toBe(2);
    expect(r.healthyAccounts).toBe(2);
  });

  it('counts ready connections (key-free or environment key) as normal accounts', () => {
    const r = deriveAttention(input({ oauthAccounts: [], keyAccounts: [], readyConnections: 3 }));
    expect(r.healthyAccounts).toBe(3);
    const mixed = deriveAttention(input({ oauthAccounts: [oauth()], readyConnections: 2 }));
    expect(mixed.healthyAccounts).toBe(3);
  });

  it('does not count a paused account as needing attention, and does not call it normal', () => {
    const r = deriveAttention(input({ oauthAccounts: [oauth(), oauth({ schedulable: false })] }));
    expect(r.items.find((i) => i.kind === 'accounts')).toBeUndefined();
    expect(r.healthyAccounts).toBe(1);
  });

  it('an unhealthy paused account still needs attention (sign-in comes first)', () => {
    const r = deriveAttention(
      input({ oauthAccounts: [oauth({ healthy: false, schedulable: false })] }),
    );
    expect(r.items.find((i) => i.kind === 'accounts')?.count).toBe(1);
  });

  it('counts API-key accounts that are cooling down, out of quota or invalid', () => {
    const r = deriveAttention(
      input({
        keyAccounts: [
          { enabled: true, state: 'ready' },
          { enabled: true, state: 'cooldown' },
          { enabled: true, state: 'quota_exhausted' },
          { enabled: true, state: 'invalid' },
          { enabled: false, state: 'invalid' }, // paused on purpose
        ],
      }),
    );
    expect(r.items.find((i) => i.kind === 'accounts')?.count).toBe(3);
    expect(r.healthyAccounts).toBe(1);
  });

  it('links to the Providers list filtered to needs-attention', () => {
    const r = deriveAttention(input({ oauthAccounts: [oauth({ healthy: false })] }));
    expect(r.items[0]?.href).toBe('/providers?status=attention');
  });
});

describe('deriveAttention: errors', () => {
  it('shows the error count and rate, linking to failed requests in the current window', () => {
    const r = deriveAttention(input({ requests: 200, errors: 5 }), { range: '7d' });
    const item = r.items.find((i) => i.kind === 'errors');
    expect(item).toMatchObject({ count: 5, ratePct: 2.5, tone: 'warning' });
    expect(item?.href).toBe('/requests?range=7d&status=error');
  });

  it('turns danger when a twentieth of the traffic or more fails', () => {
    const r = deriveAttention(input({ requests: 100, errors: 5 }));
    expect(r.items.find((i) => i.kind === 'errors')?.tone).toBe('danger');
  });

  it('keeps a custom day range in the link', () => {
    const r = deriveAttention(input({ requests: 10, errors: 1 }), {
      range: 'today',
      startDate: '2026-12-01',
      endDate: '2026-12-03',
    });
    expect(r.items.find((i) => i.kind === 'errors')?.href).toBe(
      '/requests?start=2026-12-01&end=2026-12-03&status=error',
    );
  });

  it('shows nothing for zero errors and reports a null rate with no traffic', () => {
    const quiet = deriveAttention(input({ requests: 0, errors: 0 }));
    expect(quiet.items.find((i) => i.kind === 'errors')).toBeUndefined();
    expect(quiet.errorRatePct).toBeNull();
  });
});

describe('deriveAttention: keys over budget', () => {
  const key = (o: Record<string, unknown>) =>
    ({ key_id: 'k1', disabled: false, suspended: false, weekly_budget: null, ...o }) as never;
  const dim = (limit: number, used: number) => ({ limit, used, remaining: limit - used });
  const weekly = (o: Record<string, unknown>) => ({
    period_start: 'a',
    resets_at: 'b',
    requests: null,
    tokens: null,
    spend_usd: null,
    ...o,
  });

  it('counts keys whose weekly budget has nothing left in any dimension', () => {
    const r = deriveAttention(
      input({
        keys: [
          key({ key_id: 'a', weekly_budget: weekly({ spend_usd: dim(10, 10) }) }),
          key({
            key_id: 'b',
            weekly_budget: weekly({ tokens: dim(100, 40), requests: dim(5, 9) }),
          }),
          key({ key_id: 'c', weekly_budget: weekly({ spend_usd: dim(10, 3) }) }),
          key({ key_id: 'd', weekly_budget: null }),
        ],
      }),
    );
    const item = r.items.find((i) => i.kind === 'keys');
    expect(item?.count).toBe(2);
    expect(item?.href).toBe('/keys');
  });

  it('ignores revoked or suspended keys', () => {
    const r = deriveAttention(
      input({
        keys: [
          key({ disabled: true, weekly_budget: weekly({ spend_usd: dim(1, 2) }) }),
          key({ suspended: true, weekly_budget: weekly({ spend_usd: dim(1, 2) }) }),
        ],
      }),
    );
    expect(r.items.find((i) => i.kind === 'keys')).toBeUndefined();
  });
});

describe('deriveAttention: failed sources and the calm state', () => {
  it('a source that failed to load (null) simply contributes nothing', () => {
    const r = deriveAttention(input({ oauthAccounts: null, keyAccounts: null, keys: null }));
    expect(r.items).toEqual([]);
    expect(r.healthyAccounts).toBeNull();
  });

  it('is calm only when nothing needs attention, with the normal-account count and error rate', () => {
    const r = deriveAttention(
      input({ oauthAccounts: [oauth(), oauth()], requests: 500, errors: 0 }),
    );
    expect(r.calm).toBe(true);
    expect(r.healthyAccounts).toBe(2);
    expect(r.errorRatePct).toBe(0);
  });

  it('is not calm when anything needs attention', () => {
    expect(deriveAttention(input({ requests: 10, errors: 1 })).calm).toBe(false);
  });

  it('orders the items accounts, errors, keys', () => {
    const r = deriveAttention(
      input({
        oauthAccounts: [oauth({ healthy: false })],
        requests: 10,
        errors: 1,
        keys: [
          {
            key_id: 'k',
            disabled: false,
            weekly_budget: {
              period_start: '',
              resets_at: '',
              requests: null,
              tokens: null,
              spend_usd: { limit: 1, used: 2, remaining: -1 },
            },
          } as never,
        ],
      }),
    );
    expect(r.items.map((i) => i.kind)).toEqual(['accounts', 'errors', 'keys']);
  });
});

describe('attentionHref', () => {
  it('prefixes the app base path', () => {
    expect(attentionHref('/admin', '/providers?status=attention')).toBe(
      '/admin/providers?status=attention',
    );
  });
});

describe('deriveOnboarding', () => {
  const base = { accounts: 2, userKeys: 1, requestsEver: 10, lanesVisited: false };

  it('hides entirely once a provider, a client key and traffic all exist', () => {
    expect(deriveOnboarding(base).show).toBe(false);
  });

  it('shows on a fresh instance, with every step undone', () => {
    const r = deriveOnboarding({ accounts: 0, userKeys: 0, requestsEver: 0, lanesVisited: false });
    expect(r.show).toBe(true);
    expect(r.steps.map((s) => [s.id, s.done])).toEqual([
      ['provider', false],
      ['lanes', false],
      ['key', false],
      ['client', false],
    ]);
  });

  it('shows when any one condition is missing and marks the rest done', () => {
    const noKey = deriveOnboarding({ ...base, userKeys: 0, requestsEver: 0 });
    expect(noKey.show).toBe(true);
    expect(noKey.steps.find((s) => s.id === 'provider')?.done).toBe(true);
    expect(noKey.steps.find((s) => s.id === 'key')?.done).toBe(false);
    expect(deriveOnboarding({ ...base, accounts: 0 }).show).toBe(true);
    expect(deriveOnboarding({ ...base, requestsEver: 0 }).show).toBe(true);
  });

  it('counts the lanes step done once visited or once traffic has flowed', () => {
    const lanes = (o: Partial<typeof base>) =>
      deriveOnboarding({ ...base, requestsEver: 0, userKeys: 0, ...o }).steps.find(
        (s) => s.id === 'lanes',
      )?.done;
    expect(lanes({ lanesVisited: true })).toBe(true);
    expect(lanes({})).toBe(false);
    expect(
      deriveOnboarding({ ...base, requestsEver: 3, accounts: 0 }).steps.find(
        (s) => s.id === 'lanes',
      )?.done,
    ).toBe(true);
  });

  it('sends each step to its page; the last one opens the connect dialog on Keys', () => {
    const r = deriveOnboarding({ accounts: 0, userKeys: 0, requestsEver: 0, lanesVisited: false });
    expect(r.steps.map((s) => s.href)).toEqual([
      '/providers',
      '/lanes',
      '/keys',
      '/keys?connect=1',
    ]);
  });

  it('stays hidden while any source is still unknown (null), so a failed read never nags', () => {
    expect(
      deriveOnboarding({ accounts: null, userKeys: 0, requestsEver: 0, lanesVisited: false }).show,
    ).toBe(false);
    expect(
      deriveOnboarding({ accounts: 0, userKeys: null, requestsEver: 0, lanesVisited: false }).show,
    ).toBe(false);
    expect(
      deriveOnboarding({ accounts: 0, userKeys: 0, requestsEver: null, lanesVisited: false }).show,
    ).toBe(false);
  });
});
