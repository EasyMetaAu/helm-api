import { readFileSync } from 'node:fs';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setAccountPrivacy } from '$lib/account-privacy';
import UpstreamProviderUsage from './UpstreamProviderUsage.svelte';

const HOUR = 3_600_000;

type Fixture = {
  configured: true;
  source: string;
  snapshot: {
    schemaVersion: 1;
    generatedAt: number;
    providers: Array<{
      id: string;
      name: string;
      accounts: Array<Record<string, unknown>>;
    }>;
    usage: Array<Record<string, unknown>>;
    quota: Array<Record<string, unknown>>;
    apiKeyPools: Array<Record<string, unknown>>;
  };
};

function fixture(): Fixture {
  return {
    configured: true,
    source: 'https://helm.example',
    snapshot: {
      schemaVersion: 1,
      generatedAt: Date.now(),
      providers: [
        {
          id: 'anthropic',
          name: 'Claude upstream',
          accounts: [
            {
              account: 'remote-account',
              email: 'remote@example.test',
              healthy: true,
              schedulable: true,
              anthropicPlanType: 'max',
            },
          ],
        },
      ],
      usage: [
        {
          providerId: 'anthropic',
          account: 'remote-account',
          requests: 42,
          tokens: 1536,
          costUsd: null,
          rpm: 0.7,
        },
      ],
      quota: [
        {
          providerId: 'anthropic',
          account: 'remote-account',
          capturedAt: Date.now(),
          source: 'anthropic',
          usageLimitedUntilMs: null,
          windows: [
            { key: '5h', usedPercent: 74, resetsAtMs: Date.now() + HOUR, windowMinutes: 300 },
          ],
        },
      ],
      apiKeyPools: [],
    },
  };
}

const respondWith = (body: unknown) =>
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json(body)),
  );
const card = () => screen.getByRole('region', { name: 'Upstream usage' });

describe('upstream provider usage', () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setAccountPrivacy(false);
  });

  it('names the source and the update time in the header, with one help sentence and an icon refresh', async () => {
    respondWith(fixture());
    render(UpstreamProviderUsage);
    await screen.findByText('remote-account');
    expect(card()).toHaveTextContent(/Upstream usage\s*·\s*helm\.example\s*·\s*Updated /);
    expect(card()).not.toHaveTextContent('https://');
    expect(
      screen.getByText(
        'Quota is the account’s whole allowance; requests and tokens count only traffic through the upstream Helm.',
      ),
    ).toBeInTheDocument();
    const refresh = screen.getByRole('button', { name: 'Refresh upstream usage' });
    expect(refresh.textContent?.trim()).toBe('');
    expect(refresh.className).toContain('btn-icon');
  });

  it('lists subscription and key accounts in one table, grouped by vendor like the main list', async () => {
    const data = fixture();
    data.snapshot.apiKeyPools = [
      {
        id: 'deepseek',
        type: 'openai',
        accounts: [
          { id: 'k1', name: 'Team key', enabled: true, state: 'ready', nextRetryAt: null },
        ],
        usage: [{ account: 'k1', requests: 7, tokens: 2048, costUsd: 0.5 }],
      },
    ];
    respondWith(data);
    render(UpstreamProviderUsage);
    await screen.findByText('Team key');
    expect(screen.getAllByRole('table')).toHaveLength(1);
    expect(
      screen
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent?.trim())
        .filter(Boolean),
    ).toEqual(['Account', 'Usage', 'Quota', 'More actions']);
    // Every vendor has one account here, so a header per vendor would only repeat the row.
    expect(screen.queryAllByTestId('upstream-family-name')).toHaveLength(0);
    const keyRow = screen.getByText('Team key').closest('tr')!;
    expect(within(keyRow).getByText('Normal')).toBeInTheDocument();
    expect(within(keyRow).getByTestId('provider-calls-cell')).toHaveTextContent(
      '7 calls · Last 24 hours',
    );
    const subscriptionRow = screen.getByText('remote-account').closest('tr')!;
    expect(within(subscriptionRow).getByTestId('provider-calls-cell')).toHaveTextContent(
      '42 calls',
    );
    expect(within(subscriptionRow).getByTestId('provider-calls-cell')).toHaveTextContent('Today');
  });

  it('draws a vendor header once a vendor holds more than one account, in natural order', async () => {
    const data = fixture();
    data.snapshot.providers[0]!.accounts.push({
      account: 'remote-account-10',
      healthy: true,
      schedulable: true,
    });
    data.snapshot.providers[0]!.accounts.push({
      account: 'remote-account-9',
      healthy: true,
      schedulable: true,
    });
    data.snapshot.usage.push(
      {
        providerId: 'anthropic',
        account: 'remote-account-10',
        requests: 3,
        tokens: 10,
        costUsd: null,
        rpm: 0,
      },
      {
        providerId: 'anthropic',
        account: 'remote-account-9',
        requests: 3,
        tokens: 10,
        costUsd: null,
        rpm: 0,
      },
    );
    data.snapshot.apiKeyPools = [
      {
        id: 'deepseek',
        type: 'openai',
        accounts: [
          { id: 'k1', name: 'Team key', enabled: true, state: 'ready', nextRetryAt: null },
        ],
        usage: [{ account: 'k1', requests: 7, tokens: 2048, costUsd: 0.5 }],
      },
    ];
    respondWith(data);
    render(UpstreamProviderUsage);
    await screen.findByText('Team key');
    const groups = screen.getAllByTestId('upstream-family-name').map((g) => g.textContent);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatch(/Claude/);
    expect(groups[1]).toMatch(/DeepSeek/);
    const names = screen.getAllByTestId('upstream-account-row').map((row) => row.textContent ?? '');
    const nine = names.findIndex((text) => text.includes('remote-account-9'));
    const ten = names.findIndex((text) => text.includes('remote-account-10'));
    expect(nine).toBeGreaterThanOrEqual(0);
    expect(nine).toBeLessThan(ten);
  });

  it('opens the account page from the row, scoped to the upstream, and offers no account mutations', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json(fixture()));
    vi.stubGlobal('fetch', fetcher);
    render(UpstreamProviderUsage);
    const row = (await screen.findByText('remote-account')).closest('tr')!;
    expect(within(row).getByRole('link', { name: /remote-account/ })).toHaveAttribute(
      'href',
      expect.stringContaining('source=upstream'),
    );
    expect(
      screen.queryByRole('button', { name: /reset|disconnect|test|manage|reconnect/i }),
    ).not.toBeInTheDocument();
    expect(
      fetcher.mock.calls.every(
        (call) => call.length === 1 || !Reflect.get(call[1] ?? {}, 'method'),
      ),
    ).toBe(true);
  });

  it('draws the quota as bars of what is left, with the reset time under them', async () => {
    respondWith(fixture());
    const { container } = render(UpstreamProviderUsage);
    await screen.findByText('remote-account');
    expect(screen.getByText('26% left')).toBeInTheDocument();
    const bar = screen.getByRole('progressbar', { name: /5h/ });
    expect(bar).toHaveAttribute('aria-valuenow', '26');
    expect(container.querySelector('.progress-bar')).toHaveStyle({ width: '26%' });
    expect(screen.getByText(/resets in 0?\d?h? ?\d*m?/)).toBeInTheDocument();
  });

  it('shows an exhausted weekly window in the danger colour with a readable reset', async () => {
    const data = fixture();
    data.snapshot.quota[0]!.windows = [
      {
        key: 'primary',
        usedPercent: 100,
        resetsAtMs: Date.now() + 5 * 86_400_000 + 4 * HOUR + 1_800_000,
        windowMinutes: 10_080,
      },
    ];
    respondWith(data);
    const { container } = render(UpstreamProviderUsage);
    await screen.findByText('0% left');
    expect(screen.getByText('Weekly')).toBeVisible();
    expect(screen.getByText(/resets in 5d 4h/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '0');
    expect(container.querySelector('.progress-bar.bg-danger')).toBeInTheDocument();
  });

  it('uses the main list’s colours: calm until 25% is left, warning to 10%, danger below', async () => {
    const data = fixture();
    data.snapshot.quota[0]!.windows = [
      { key: 'a', usedPercent: 60, resetsAtMs: null, windowMinutes: 300 },
      { key: 'b', usedPercent: 80, resetsAtMs: null, windowMinutes: null },
    ];
    respondWith(data);
    const { container } = render(UpstreamProviderUsage);
    await screen.findByText('40% left');
    const bars = [...container.querySelectorAll('.progress-bar')];
    expect(bars[0]).toHaveClass('bg-ink-muted');
    expect(bars[1]).toHaveClass('bg-warning');
  });

  it('shows at most two bars and counts the rest as +N with a tooltip', async () => {
    const data = fixture();
    data.snapshot.quota[0]!.windows = [
      { key: '5h', usedPercent: 10, resetsAtMs: null, windowMinutes: 300 },
      { key: '7d', usedPercent: 90, resetsAtMs: null, windowMinutes: 10_080 },
      { key: '7d-opus', usedPercent: 50, resetsAtMs: null, windowMinutes: 10_080 },
    ];
    respondWith(data);
    render(UpstreamProviderUsage);
    await screen.findByText('remote-account');
    expect(screen.getAllByRole('progressbar')).toHaveLength(2);
    expect(screen.getByTestId('provider-quota-more')).toHaveTextContent('+1');
  });

  it('keeps the full quota details one click away, in the row menu', async () => {
    respondWith(fixture());
    render(UpstreamProviderUsage);
    const row = (await screen.findByText('remote-account')).closest('tr')!;
    await fireEvent.click(within(row).getByTestId('provider-actions'));
    const menu = screen.getByRole('dialog', { name: 'More actions' });
    await fireEvent.click(within(menu).getByRole('button', { name: 'Quota details' }));
    const details = await screen.findByRole('dialog', { name: /^Quota details · / });
    expect(details).toHaveTextContent('Quota captured at');
    expect(details).toHaveTextContent('5h');
  });

  describe('accounts with nothing to show', () => {
    function withIdleAccounts(): Fixture {
      const data = fixture();
      data.snapshot.providers[0]!.accounts.push(
        { account: 'quiet-one', healthy: true, schedulable: true },
        { account: 'quiet-two', healthy: true, schedulable: true },
      );
      return data;
    }

    it('sets them aside in one closing line that opens them', async () => {
      respondWith(withIdleAccounts());
      const onShowIdle = vi.fn();
      render(UpstreamProviderUsage, { onShowIdle });
      await screen.findByText('remote-account');
      expect(screen.queryByText('quiet-one')).toBeNull();
      const more = screen.getByRole('button', { name: '2 more accounts have no usage today' });
      await fireEvent.click(more);
      expect(onShowIdle).toHaveBeenCalledWith(true);
    });

    it('lists them when the address says upstream=all, and offers to hide them again', async () => {
      respondWith(withIdleAccounts());
      const onShowIdle = vi.fn();
      render(UpstreamProviderUsage, { showIdle: true, onShowIdle });
      await screen.findByText('quiet-one');
      expect(screen.getByText('quiet-two')).toBeInTheDocument();
      await fireEvent.click(screen.getByRole('button', { name: 'Hide 2 accounts without usage' }));
      expect(onShowIdle).toHaveBeenCalledWith(false);
    });

    it('always lists an account that needs sign-in, first in its group', async () => {
      const data = withIdleAccounts();
      data.snapshot.providers[0]!.accounts.push({
        account: 'broken-one',
        healthy: false,
        schedulable: true,
      });
      respondWith(data);
      render(UpstreamProviderUsage);
      await screen.findByText('broken-one');
      const names = screen
        .getAllByTestId('provider-account-cell')
        .map((cell) => cell.firstElementChild?.textContent);
      expect(names).toEqual(['broken-one', 'remote-account']);
      const broken = screen.getByText('broken-one').closest('tr')!;
      expect(within(broken).getByText('Needs sign-in')).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: '2 more accounts have no usage today' }),
      ).toBeInTheDocument();
    });

    it('hides the usage and quota columns when no listed account has a value for them', async () => {
      const data = fixture();
      data.snapshot.usage = [];
      data.snapshot.quota = [];
      data.snapshot.providers[0]!.accounts.push({
        account: 'broken-one',
        healthy: false,
        schedulable: true,
      });
      data.snapshot.providers[0]!.accounts.shift();
      respondWith(data);
      render(UpstreamProviderUsage);
      await screen.findByText('broken-one');
      expect(
        screen
          .getAllByRole('columnheader')
          .map((cell) => cell.textContent?.trim())
          .filter(Boolean),
      ).toEqual(['Account', 'More actions']);
    });
  });

  it('shows no card at all when the upstream has no accounts', async () => {
    const data = fixture();
    data.snapshot.providers = [];
    data.snapshot.usage = [];
    data.snapshot.quota = [];
    respondWith(data);
    const { container } = render(UpstreamProviderUsage);
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    expect(container.querySelector('section')).toBeNull();
  });

  it('says once, quietly, that the figures are old, not once per row', async () => {
    const data = fixture();
    data.snapshot.providers[0]!.accounts.push({
      account: 'second-account',
      healthy: true,
      schedulable: true,
    });
    data.snapshot.usage.push({
      providerId: 'anthropic',
      account: 'second-account',
      requests: 1,
      tokens: 10,
      costUsd: null,
      rpm: 0,
    });
    for (const q of data.snapshot.quota) q.capturedAt = Date.now() - 3 * HOUR;
    data.snapshot.generatedAt = Date.now() - 3 * HOUR;
    respondWith(data);
    const { container } = render(UpstreamProviderUsage);
    await screen.findByText('remote-account');
    expect(screen.getAllByTestId('upstream-stale')).toHaveLength(1);
    expect(container.querySelector('.badge-warning')).toBeNull();
  });

  it('shows no stale line for a fresh snapshot', async () => {
    respondWith(fixture());
    render(UpstreamProviderUsage);
    await screen.findByText('remote-account');
    expect(screen.queryByTestId('upstream-stale')).toBeNull();
  });

  it('hides names, e-mail addresses and the source while privacy mode is on', async () => {
    setAccountPrivacy(true);
    respondWith(fixture());
    render(UpstreamProviderUsage);
    await screen.findAllByTestId('provider-account-cell');
    expect(card().innerHTML).not.toMatch(/remote-account|remote@example\.test|helm\.example/);
    expect(
      within(screen.getAllByTestId('upstream-account-row')[0]!).getByRole('link'),
    ).toHaveAttribute('href', expect.stringContaining('/providers/private-'));
  });

  it('keeps the last good read and says in a callout that the new read failed', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json(fixture()))
        .mockRejectedValue(new Error('offline')),
    );
    render(UpstreamProviderUsage);
    await screen.findByText('remote-account');
    await fireEvent.click(screen.getByRole('button', { name: 'Refresh upstream usage' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('unavailable'));
    expect(screen.getByText('remote-account')).toBeInTheDocument();
    expect(screen.getByText('26% left')).toBeInTheDocument();
  });

  it('shows a callout, and no table, when the first read fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ error: 'x' }, { status: 502 })),
    );
    render(UpstreamProviderUsage);
    expect(await screen.findByRole('alert')).toHaveTextContent('unavailable');
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('hides the view when upstream usage is not configured', async () => {
    respondWith({ configured: false });
    const { container } = render(UpstreamProviderUsage);
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    expect(container.querySelector('section')).toBeNull();
  });

  it('uses no text smaller than the caption size', () => {
    for (const file of [
      'UpstreamProviderUsage.svelte',
      '../providers/QuotaBars.svelte',
      '../providers/AccountIdentity.svelte',
      '../providers/AccountUsage.svelte',
    ]) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8');
      expect(source, file).not.toMatch(/text-\[\d+px\]/);
    }
  });
});
