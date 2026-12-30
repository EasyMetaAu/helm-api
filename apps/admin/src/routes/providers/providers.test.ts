import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { chooseValue, readOptions, shownLabel } from '$lib/test/select';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateAll } from '$app/navigation';
import { setAccountPrivacy } from '$lib/account-privacy';
import type {
  OAuthAdminRefreshStatus,
  OAuthOverview,
  OAuthProviderStatus,
  OAuthQuotaSnapshot,
  OAuthSelectionStrategy,
  OAuthUsageRow,
} from '$lib/api/oauth.js';
import ProvidersPage from './+page.svelte';

const logoutOAuth = vi.fn();
const resetUsageLimit = vi.fn();
const getAccountModels = vi.fn();
const getAccountProxy = vi.fn();
const getAccountSchedule = vi.fn();
const setAccountModels = vi.fn();
const setAccountSchedule = vi.fn();
const setSelectionStrategy = vi.fn();
const streamAccountTest = vi.fn();
const consumeCodexResetCredit = vi.fn();
const getAnthropicResetStatus = vi.fn();
const consumeAnthropicReset = vi.fn();
const getOAuthOverview = vi.fn();
const requestOAuthRefresh = vi.fn();
const startManualPaste = vi.fn();
vi.mock('$lib/api/oauth.js', () => ({
  completeManualPaste: vi.fn(),
  getAnthropicResetStatus: (...args: unknown[]) => getAnthropicResetStatus(...args),
  consumeAnthropicReset: (...args: unknown[]) => consumeAnthropicReset(...args),
  consumeCodexResetCredit: (...args: unknown[]) => consumeCodexResetCredit(...args),
  getAccountModels: (...args: unknown[]) => getAccountModels(...args),
  getAccountProxy: (...args: unknown[]) => getAccountProxy(...args),
  getAccountSchedule: (...args: unknown[]) => getAccountSchedule(...args),
  getOAuthOverview: (...args: unknown[]) => getOAuthOverview(...args),
  logoutOAuth: (...args: unknown[]) => logoutOAuth(...args),
  pollDeviceCode: vi.fn(),
  resetUsageLimit: (...args: unknown[]) => resetUsageLimit(...args),
  requestOAuthRefresh: (...args: unknown[]) => requestOAuthRefresh(...args),
  setAccountModels: (...args: unknown[]) => setAccountModels(...args),
  setAccountProxy: vi.fn(),
  setAccountSchedule: (...args: unknown[]) => setAccountSchedule(...args),
  setSelectionStrategy: (...args: unknown[]) => setSelectionStrategy(...args),
  startDeviceCode: vi.fn(),
  startManualPaste: (...args: unknown[]) => startManualPaste(...args),
  streamAccountTest: (...args: unknown[]) => streamAccountTest(...args),
}));

const invalidateAllMock = vi.mocked(invalidateAll);

function provider(overrides: Partial<OAuthProviderStatus> = {}): OAuthProviderStatus {
  return {
    id: 'anthropic',
    name: 'Anthropic (Claude Pro/Max)',
    flow: 'manual_paste',
    accounts: [
      {
        account: 'acct-claude',
        expiresAt: null,
        updatedAt: Date.now(),
        healthy: true,
        priority: 10,
        schedulable: true,
        fastMode: false,
        // Redacted egress proxy (password never crosses) + effective routable models,
        // both folded onto the row by the gateway — the two new list columns.
        proxy: { type: 'socks5', host: '10.0.0.1', port: 1080, hasPassword: true },
        models: ['claude-opus-4-6', 'claude-sonnet-4-6', 'claude-haiku-4-5'],
      },
    ],
    ...overrides,
  };
}

const usage: OAuthUsageRow[] = [
  {
    providerId: 'anthropic',
    account: 'acct-claude',
    requests: 42,
    tokens: 1536,
    costUsd: 0.034,
    rpm: 0.7,
  },
];

const quota: OAuthQuotaSnapshot[] = [
  {
    providerId: 'anthropic',
    account: 'acct-claude',
    windows: [
      { key: '5h', usedPercent: 74, resetsAtMs: Date.now() + 3_600_000, windowMinutes: 300 },
    ],
    capturedAt: Date.now(),
    source: 'anthropic',
    usageLimitedUntilMs: null,
  },
];

const idleRefresh: OAuthAdminRefreshStatus = {
  state: 'idle',
  jobId: null,
  requestedAt: null,
  startedAt: null,
  finishedAt: null,
  lastSuccessAt: null,
  nextAllowedAt: null,
  error: null,
};

// One more connection next to the subscription account, so the list has two kinds and two rows.
// A connection with a key in the environment is a normal row; a key-free one is a plain row.
function stubOneKeyConnection({ keyless = false }: { keyless?: boolean } = {}): void {
  const connection = {
    id: 'home',
    label: 'Home',
    type: 'openai',
    base_url: 'https://home.example.test/v1',
    models: [],
    poolId: 'home',
    keyless,
    managed: false,
    legacyCredentialAvailable: !keyless,
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/admin/api/agy/accounts') return Response.json({ accounts: [] });
      if (url.startsWith('/admin/api/upstream/provider-usage'))
        return Response.json({ configured: false });
      if (url === '/admin/api/api-key-pools')
        return Response.json({
          pools: keyless
            ? []
            : [
                {
                  id: 'home',
                  type: 'openai',
                  configured: false,
                  timezone: 'UTC',
                  strategy: 'round_robin',
                  models: [],
                  accounts: [],
                  usage: [],
                },
              ],
        });
      if (url === '/admin/api/providers')
        return Response.json({ configured: true, providers: [connection] });
      throw new Error(`Unexpected request: ${url}`);
    }),
  );
}

function renderPage(
  overrides: Partial<{
    configured: boolean;
    selectionStrategy: OAuthSelectionStrategy;
    providers: OAuthProviderStatus[];
    usage: OAuthUsageRow[];
    quota: OAuthQuotaSnapshot[];
    refresh: OAuthAdminRefreshStatus;
    loadError?: string;
  }> = {},
) {
  return render(ProvidersPage, {
    data: {
      configured: true,
      selectionStrategy: 'balanced',
      providers: [provider()],
      usage,
      quota,
      refresh: idleRefresh,
      ...overrides,
    },
  });
}

// The slim row keeps only what is needed to scan the list; priority, the option switches and
// the connection live in the row's expand area (click the chevron or an empty part of the row).
// The row "⋯" menu is a top-layer popover moved to <body>: its items exist only while it
// is open, and live outside the row.
async function openMenu(row: HTMLElement): Promise<HTMLElement> {
  const open = screen.queryByRole('dialog', { name: 'More actions' });
  if (open) return open;
  await fireEvent.click(within(row).getByTestId('provider-actions'));
  return screen.getByRole('dialog', { name: 'More actions' });
}

// Test lives in the row menu (the whole row opens the account, so there is no Details button).
async function clickTest(row: HTMLElement): Promise<void> {
  await fireEvent.click(within(await openMenu(row)).getByRole('button', { name: 'Test' }));
}

// The account name inside a row (the row link wraps the whole account cell).
const rowName = (row: HTMLElement): string | undefined =>
  within(row).getByTestId('provider-account-cell').firstElementChild?.textContent ?? undefined;

function hoverTooltip(target: Element): string {
  target.dispatchEvent(new MouseEvent('mouseenter'));
  const tip = screen.getByRole('tooltip');
  expect(target).not.toHaveAttribute('title');
  expect(target).toHaveAttribute('aria-describedby', tip.id);
  target.dispatchEvent(new MouseEvent('mouseleave'));
  expect(tip).not.toBeInTheDocument();
  return tip.textContent ?? '';
}

describe('providers page', () => {
  it('masks account names, identifying tooltips and detail links while privacy mode (set in the header menu) is on', async () => {
    const data = provider();
    data.accounts[0].email = 'stream-test@example.com';
    // The switch moved to the header account menu; the page just follows the shared store.
    expect(screen.queryByRole('switch', { name: 'Privacy mode' })).not.toBeInTheDocument();
    const page = renderPage({ providers: [data] });
    expect(screen.queryByRole('switch', { name: 'Privacy mode' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('privacy-hint')).not.toBeInTheDocument();
    setAccountPrivacy(true);
    const row = await screen.findByTestId('provider-account-row');
    await waitFor(() =>
      expect(row.innerHTML).not.toMatch(/acct-claude|stream-test@example.com|10\.0\.0\.1/),
    );
    const masked = within(row).getByTestId('provider-account-cell').firstElementChild!;
    expect(hoverTooltip(masked)).toBe(masked.textContent);
    expect(screen.getByTestId('privacy-hint')).toHaveTextContent('Privacy mode is on');
    expect(within(row).getByRole('link')).toHaveAttribute(
      'href',
      expect.stringContaining('/providers/private-'),
    );
    expect(within(row).getByText('Normal')).toBeInTheDocument();
    page.unmount();
    // The saved preference survives a reload of the page.
    renderPage({ providers: [data] });
    expect(screen.getByTestId('privacy-hint')).toBeInTheDocument();
    setAccountPrivacy(false);
    expect(hoverTooltip(await screen.findByText('acct-claude'))).toContain(
      'stream-test@example.com',
    );
    expect(screen.queryByTestId('privacy-hint')).not.toBeInTheDocument();
  });

  it('omits upstream usage when no upstream is configured', async () => {
    renderPage();
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining('/admin/api/upstream/provider-usage?'),
        expect.anything(),
      ),
    );
    expect(screen.queryByText('Upstream usage')).not.toBeInTheDocument();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setAccountPrivacy(false);
  });
  beforeEach(() => {
    // RefreshControl persists the chosen auto-refresh interval here; a leftover 5s
    // choice from one test would otherwise tick inside every later fake-timer test.
    localStorage.clear();
    // The Toolbar measures itself; jsdom has no ResizeObserver.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/admin/api/agy/accounts') return Response.json({ accounts: [] });
        if (url.startsWith('/admin/api/upstream/provider-usage'))
          return Response.json({ configured: false });
        if (url === '/admin/api/api-key-pools') return Response.json({ pools: [] });
        if (url === '/admin/api/providers')
          return Response.json({ configured: true, providers: [] });
        throw new Error(`Unexpected request: ${url}`);
      }),
    );
    resetUsageLimit.mockReset();
    logoutOAuth.mockReset();
    getAnthropicResetStatus.mockReset();
    consumeAnthropicReset.mockReset();
    getAccountModels.mockReset();
    getAccountProxy.mockReset();
    getAccountSchedule.mockReset();
    setAccountModels.mockReset();
    setAccountSchedule.mockReset();
    setSelectionStrategy.mockReset();
    streamAccountTest.mockReset();
    consumeCodexResetCredit.mockReset();
    getOAuthOverview.mockReset();
    requestOAuthRefresh.mockReset();
    startManualPaste.mockReset();
    invalidateAllMock.mockReset();
    logoutOAuth.mockResolvedValue(undefined);
    getAccountModels.mockResolvedValue({
      available: [],
      enabled: [],
      canPull: true,
      modelsMode: 'auto',
    });
    getAccountProxy.mockResolvedValue(null);
    getAccountSchedule.mockResolvedValue({
      priority: 50,
      schedulable: true,
      autoReset: false,
      allowSpendRemainingCredits: false,
      fastMode: false,
    });
    setAccountModels.mockResolvedValue(undefined);
    setAccountSchedule.mockResolvedValue(undefined);
    setSelectionStrategy.mockResolvedValue(undefined);
    getOAuthOverview.mockResolvedValue({
      configured: true,
      selectionStrategy: 'balanced',
      providers: [provider()],
      usage,
      quota,
      refresh: idleRefresh,
    } satisfies OAuthOverview);
    requestOAuthRefresh.mockResolvedValue({
      accepted: true,
      coalesced: false,
      retryAfterMs: 0,
      status: { ...idleRefresh, state: 'queued', jobId: 'refresh-1', requestedAt: Date.now() },
    });
    startManualPaste.mockResolvedValue({
      sessionId: 'reconnect-session',
      authorizeUrl: 'https://auth.example/reconnect',
    });
  });

  it('uses one provider list with an authentication field instead of separate provider sections', async () => {
    renderPage();
    await screen.findByTestId('provider-account-row');
    expect(screen.getByRole('columnheader', { name: /Quota and balance/ })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Subscription Providers' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Provider connections' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Key providers' })).toBeNull();
    expect(screen.getAllByRole('table')).toHaveLength(1);
  });

  function mockAgy(initial: Record<string, string> = {}, fiveHourReset: string | null = null) {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const bound = new Map(Object.entries(initial));
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === '/admin/api/agy/accounts')
        return Response.json({ accounts: ['primary', 'secondary'] });
      if (!url.startsWith('/admin/api/agy/')) return original(url, init);
      const [, , , , slot, action] = url.split('/');
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (action === 'login')
        return Response.json({
          challenge: 'session-' + slot,
          url: 'https://accounts.google.com/auth',
        });
      if (action === 'bind') {
        if (body.challenge !== 'session-' + slot || body.code !== 'good')
          return new Response(null, { status: 401 });
        bound.set(slot, body.label);
      }
      if (action === 'logout') bound.delete(slot);
      const remaining = action === 'refresh' ? 40 : 99.84;
      return Response.json(
        bound.has(slot)
          ? {
              signedIn: true,
              label: bound.get(slot),
              email: slot + '@example.org',
              capturedAt: 1798257600000,
              windows:
                slot === 'primary'
                  ? [
                      { id: 'a', group: 'Gemini', window: '5h', remaining, reset: fiveHourReset },
                      {
                        id: 'b',
                        group: 'Gemini',
                        window: 'weekly',
                        remaining: 0,
                        reset: '2026-12-30T00:00:00Z',
                      },
                    ]
                  : [],
            }
          : { signedIn: false },
      );
    });
    vi.stubGlobal('fetch', fetcher);
    vi.stubGlobal('open', vi.fn());
    return { fetcher, bound };
  }

  async function chooseAgy() {
    await fireEvent.click(screen.getByRole('button', { name: 'Add provider' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'OAuth login' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Connect a subscription' }));
    await chooseValue(dialog.getByRole('combobox', { name: 'Provider' }), 'agy');
    expect(dialog.queryByText('Use a proxy (optional)')).toBeNull();
    return dialog;
  }

  it('shows each Agy reset countdown alongside its remaining percentage', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime('2026-12-25T08:00:00Z');
      mockAgy({ primary: 'Work' }, '2026-12-25T18:15:00+08:00');
      renderPage({ providers: [] });
      const bars = await screen.findByTestId('provider-quota-windows');
      expect(bars).toHaveTextContent(/Remaining 99\.84%\s*resets in 2h 15m/);
      expect(bars).toHaveTextContent(/Remaining 0%\s*resets in 4d 16h/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('marks missing and past Agy reset times as unknown instead of guessing from the window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime('2026-12-30T00:01:00Z');
      mockAgy({ primary: 'Work' });
      renderPage({ providers: [] });
      const bars = await screen.findByTestId('provider-quota-windows');
      expect(within(bars).getAllByText('Reset time unknown')).toHaveLength(2);
      expect(bars).not.toHaveTextContent('resets in');
    } finally {
      vi.useRealTimers();
    }
  });

  it('adds Agy via OAuth one account at a time, hiding empty workers and releasing only the disconnected account', async () => {
    const { bound, fetcher } = mockAgy();
    renderPage();
    await waitFor(() =>
      expect(fetcher.mock.calls.some(([url]) => url.endsWith('/secondary/usage'))).toBe(true),
    );
    expect(screen.queryByText(/Antigravity|primary|secondary/)).toBeNull();
    expect(screen.queryByTestId('agy-accounts')).toBeNull();
    for (const name of ['Work', 'Personal']) {
      const dialog = await chooseAgy();
      await fireEvent.input(dialog.getByLabelText(/Account label/), { target: { value: name } });
      await fireEvent.click(dialog.getByRole('button', { name: 'Start sign-in' }));
      const code = await dialog.findByPlaceholderText('Paste the authorization code');
      expect(code).toHaveAttribute('type', 'password');
      expect(screen.getAllByTestId('provider-account-row')).toHaveLength(1 + bound.size);
      await fireEvent.input(code, { target: { value: 'good' } });
      await fireEvent.click(dialog.getByRole('button', { name: 'Finish' }));
      await screen.findByText(name);
      expect(screen.getAllByTestId('provider-account-row')).toHaveLength(1 + bound.size);
    }
    expect([...bound]).toEqual([
      ['primary', 'Work'],
      ['secondary', 'Personal'],
    ]);
    expect(startManualPaste).not.toHaveBeenCalled();
    expect(screen.getAllByRole('table')).toHaveLength(1);
    const row = screen
      .getAllByTestId('provider-account-row')
      .find((r) => within(r).queryByText('Work'))!;
    expect(within(row).getByText('0.16% used')).toBeInTheDocument();
    expect(within(row).getByText(/Remaining 99.84%/)).toBeInTheDocument();
    expect(within(row).getByTestId('provider-quota-windows')).toBeInTheDocument();
    expect(within(row).getByRole('progressbar', { name: '5h · Gemini' })).toBeInTheDocument();
    expect(within(row).getByRole('progressbar', { name: 'Weekly · Gemini' })).toBeInTheDocument();
    await fireEvent.click(
      within(await openMenu(row)).getByRole('button', { name: 'Quota details' }),
    );
    const detail = within(await screen.findByRole('dialog', { name: 'Quota details · Work' }));
    expect(detail.getByText(/Resets at/)).toBeInTheDocument();
    expect(detail.getByText(/Quota captured at/)).toBeInTheDocument();
    expect(detail.getByText(/Remaining 99.84%/)).toBeInTheDocument();
    await fireEvent.click(detail.getByTestId('agy-quota-close'));
    expect(screen.getByText('Quota unavailable')).toBeInTheDocument();
    await fireEvent.click(within(await openMenu(row)).getByRole('button', { name: 'Refresh' }));
    await screen.findByText('60% used');
    expect(
      fetcher.mock.calls.filter(([url]) => url.endsWith('/refresh')).map(([url]) => url),
    ).toEqual(['/admin/api/agy/primary/refresh']);
    const full = await chooseAgy();
    expect(full.getByRole('button', { name: 'Start sign-in' })).toBeDisabled();
    await fireEvent.click(full.getByRole('button', { name: 'Cancel' }));
    await fireEvent.click(within(await openMenu(row)).getByRole('button', { name: 'Disconnect' }));
    const confirm = within(await screen.findByRole('dialog', { name: 'Confirm disconnect' }));
    expect(confirm.getByText('Work')).toBeInTheDocument();
    await fireEvent.click(confirm.getByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(screen.queryByText('Work')).toBeNull());
    expect(screen.getByText('Personal')).toBeInTheDocument();
    expect([...bound]).toEqual([['secondary', 'Personal']]);
    expect(logoutOAuth).not.toHaveBeenCalled();
    expect((await chooseAgy()).getByRole('button', { name: 'Start sign-in' })).toBeEnabled();
  });

  it('keeps Agy out of the list on cancelled or failed authorization', async () => {
    const { bound } = mockAgy();
    renderPage();
    for (const cancel of [true, false]) {
      const dialog = await chooseAgy();
      await fireEvent.click(dialog.getByRole('button', { name: 'Start sign-in' }));
      const code = await dialog.findByPlaceholderText('Paste the authorization code');
      if (!cancel) {
        await fireEvent.input(code, { target: { value: 'bad' } });
        await fireEvent.click(dialog.getByRole('button', { name: 'Finish' }));
        await dialog.findByRole('alert');
      }
      await fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
      expect(bound.size).toBe(0);
      expect(screen.queryByText(/Antigravity|primary|secondary/)).toBeNull();
      expect(screen.getAllByTestId('provider-account-row')).toHaveLength(1);
    }
  });

  it('keeps the last Agy quota visible on a transient refresh error and recovers', async () => {
    const { fetcher } = mockAgy({ primary: 'Work' });
    renderPage();
    await screen.findByText('Work');
    const row = screen
      .getAllByTestId('provider-account-row')
      .find((r) => within(r).queryByText('Work'))!;
    const refresh = async () =>
      fireEvent.click(within(await openMenu(row)).getByRole('button', { name: 'Refresh' }));
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await refresh();
    await screen.findByText('Stale quota snapshot');
    expect(within(row).getByText(/Remaining 99.84%/)).toBeInTheDocument();
    await refresh();
    await screen.findByText('60% used');
    expect(screen.queryByText('Stale quota snapshot')).toBeNull();
  });

  it('masks Agy labels and addresses and refreshes all bound subscriptions', async () => {
    mockAgy({ primary: 'private-work', secondary: 'private-home' });
    setAccountPrivacy(true);
    renderPage();
    await screen.findByText('Quota unavailable');
    expect(screen.queryByText(/private-|@example/)).toBeNull();
    expect(screen.getAllByTestId('provider-account-row')).toHaveLength(3);
    await fireEvent.click(screen.getByTestId('refresh-now'));
    await screen.findByText('60% used');
    expect(screen.queryByText(/private-|@example/)).toBeNull();
  });

  it('lists shared key pools once and filters keyless connections without duplicating tables', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/admin/api/providers')
          return Response.json({
            configured: true,
            providers: [
              ...['openai', 'responses'].map((id) => ({
                id,
                label: id,
                type: 'openai',
                base_url: 'https://api.example.test/v1',
                models: [],
                poolId: 'shared',
                managed: true,
                legacyCredentialAvailable: true,
              })),
              {
                id: 'home',
                label: 'Home GPU',
                type: 'openai',
                base_url: 'http://192.168.1.2/v1',
                models: [],
                poolId: 'home',
                keyless: true,
                managed: false,
                legacyCredentialAvailable: false,
              },
            ],
          });
        if (url === '/admin/api/api-key-pools')
          return Response.json({
            pools: [
              {
                id: 'shared',
                type: 'openai',
                configured: true,
                timezone: 'UTC',
                strategy: 'round_robin',
                models: ['m'],
                accounts: [],
                usage: [],
              },
            ],
          });
        return original(url, init);
      }),
    );
    renderPage();
    await screen.findAllByText('Home GPU'); // its own group header and its row
    expect(screen.getAllByTestId('key-provider-row')).toHaveLength(1);
    const cell = within(screen.getByTestId('key-provider-row')).getByTestId(
      'provider-account-cell',
    );
    expect(hoverTooltip(cell.firstElementChild!)).toContain('Shared by 2 connections');
    expect(screen.getAllByRole('table')).toHaveLength(1);
    await fireEvent.click(screen.getByRole('radio', { name: 'No key required' }));
    expect(screen.queryByTestId('provider-account-row')).toBeNull();
    expect(screen.queryByTestId('key-provider-row')).toBeNull();
    expect(screen.getByTestId('unpooled-provider-row')).toHaveTextContent('No key required');
    expect(screen.queryByText('No saved keys')).toBeNull();
  });

  it('requires the explicit Claude confirmation and cannot dismiss by backdrop or Escape', async () => {
    getAnthropicResetStatus.mockResolvedValue({
      eligible: true,
      at_limit: false,
      pending: false,
      next_grant_id: 'launch',
      grants: [
        {
          id: 'launch',
          label: 'Launch reset',
          resets_total: 1,
          resets_left: 1,
          ends_at: new Date(Date.now() + 86_400_000).toISOString(),
          clears: ['five_hour', 'seven_day'],
          paused: false,
          usable_now: true,
          use_requires_limit: false,
          blocking: [],
        },
      ],
    });
    consumeAnthropicReset.mockResolvedValue({
      result: 'reset',
      status: null,
      quotaRefreshed: true,
    });
    renderPage();
    const row = screen.getByTestId('provider-account-row');
    await fireEvent.click(
      await within(await openMenu(row)).findByRole('button', { name: /Reset weekly limit/ }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Confirm Reset weekly limit' });
    expect(consumeAnthropicReset).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/1 resets remaining/)).toBeInTheDocument();
    expect(screen.queryByTestId('modal-scrim')).not.toBeInTheDocument();
    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('dialog', { name: 'Confirm Reset weekly limit' })).toBeInTheDocument();
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(consumeAnthropicReset).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const resetButton = await within(await openMenu(row)).findByRole('button', {
      name: /Reset weekly limit/,
    });
    expect(within(resetButton).getByTestId('anthropic-reset-meta')).toHaveTextContent(
      '1 resets remaining',
    );
    await fireEvent.click(resetButton);
    const confirmation = await screen.findByRole('dialog', { name: 'Confirm Reset weekly limit' });
    await fireEvent.click(within(confirmation).getByRole('button', { name: 'Reset weekly limit' }));
    await waitFor(() => expect(consumeAnthropicReset).toHaveBeenCalledTimes(1));
  });

  it('accepts refreshed route data without entering a reactive update loop', async () => {
    const view = renderPage();

    await view.rerender({
      data: {
        configured: true,
        selectionStrategy: 'balanced',
        providers: [provider()],
        usage: [{ ...usage[0], requests: 43 }],
        quota,
        refresh: idleRefresh,
      },
    });

    expect(screen.getByTestId('provider-calls-cell')).toHaveTextContent('43');
  });

  it('labels the Grok subscription provider as experimental', () => {
    renderPage({
      providers: [
        provider({
          id: 'xai',
          name: 'xAI (SuperGrok/X Premium) · Experimental',
          flow: 'device_code',
          accounts: [
            {
              account: 'heavy',
              expiresAt: null,
              updatedAt: Date.now(),
              healthy: true,
              priority: 50,
              schedulable: true,
              proxy: null,
              models: ['grok-composer-2.5-fast'],
            },
          ],
        }),
      ],
      usage: [],
      quota: [],
    });
    expect(screen.getByText('Subscription · Experimental')).toBeInTheDocument();
    expect(screen.queryByText('GitHub Enterprise domain (optional)')).not.toBeInTheDocument();
  });

  it('renders connected subscription accounts with usage, quota, and scheduling controls', async () => {
    renderPage();

    expect(shownLabel(screen.getByLabelText('Account usage strategy'))).toBe('Balanced');
    expect(screen.getByTestId('strategy-description')).toHaveTextContent(
      'Spread new sessions across accounts while keeping sessions sticky.',
    );
    const row = screen.getByTestId('provider-account-row');
    expect(within(row).getByText('Anthropic (Claude Pro/Max)')).toBeInTheDocument();
    expect(within(row).getByTestId('provider-type-cell')).toHaveTextContent(/^\s*Subscription\s*$/);
    expect(within(row).getByText('acct-claude')).toBeInTheDocument();
    expect(within(row).getByTestId('provider-status-cell')).toHaveTextContent('Normal');
    expect(within(row).getByTestId('provider-calls-cell')).toHaveTextContent('42');
    expect(within(row).getByTestId('provider-calls-cell')).toHaveAttribute(
      'title',
      '0.7 per minute',
    );
    expect(within(row).getByTestId('provider-used-cell')).toHaveTextContent('1.5K');
    expect(within(row).getByTestId('provider-used-cell')).toHaveTextContent('$0.034');
    expect(within(row).getByText('74% used')).toBeInTheDocument();
    // The row keeps the on/off switch; priority and the options live on the account page.
    expect(within(row).getByRole('switch', { name: 'Schedulable' })).toBeChecked();
    expect(within(row).queryByRole('spinbutton', { name: 'Priority' })).not.toBeInTheDocument();
    expect(within(row).queryByRole('switch', { name: 'Fast mode' })).not.toBeInTheDocument();
    // Models and the proxy (the redacted address, never the password) are in the account tooltip.
    const details = hoverTooltip(within(row).getByText('acct-claude'));
    expect(details).toContain('claude-haiku-4-5');
    expect(details).toContain('Via proxy: socks5://10.0.0.1:1080 · ••••');
    expect(hoverTooltip(within(row).getByText('Anthropic (Claude Pro/Max)'))).toBe(
      'Anthropic (Claude Pro/Max)',
    );
  });

  it('shows each Claude account authoritative plan independently', () => {
    const base = provider();
    renderPage({
      providers: [
        provider({
          accounts: [
            { ...base.accounts[0], account: 'pro-account', anthropicPlanType: 'pro' },
            { ...base.accounts[0], account: 'max-account', anthropicPlanType: 'max' },
            { ...base.accounts[0], account: 'unknown-account', anthropicPlanType: null },
          ],
        }),
      ],
    });
    const rows = screen.getAllByTestId('provider-account-row');
    const typeOf = (accountName: string) =>
      within(rows.find((r) => within(r).queryByText(accountName)) as HTMLElement).getByTestId(
        'provider-type-cell',
      );
    expect(typeOf('pro-account')).toHaveTextContent('Subscription · Pro');
    expect(typeOf('max-account')).toHaveTextContent('Subscription · Max');
    expect(typeOf('unknown-account')).toHaveTextContent(/^\s*Subscription\s*$/);
  });

  it('renders Codex subscription identity details only when present', () => {
    renderPage({
      providers: [
        provider({
          id: 'openai-codex',
          name: 'Codex',
          accounts: [
            {
              account: 'acct-codex',
              email: 'lukin@example.com',
              chatgptPlanType: 'plus',
              chatgptAccountId: 'chatgpt-account-123',
              isFedramp: true,
              expiresAt: null,
              updatedAt: Date.now(),
              healthy: true,
              priority: 50,
              schedulable: true,
              proxy: null,
              models: ['gpt-5.6-sol'],
            },
          ],
        }),
      ],
      usage: [],
      quota: [],
    });

    const row = screen.getByTestId('provider-account-row');
    const title = hoverTooltip(within(row).getByText('acct-codex'));
    expect(title).toContain('lukin@example.com');
    expect(title).toContain('Plan: Plus');
    expect(title).toContain('ChatGPT ID: chatgpt-account-123');
    expect(title).toContain('FedRAMP');
    expect(within(row).getByTestId('provider-type-cell')).toHaveTextContent('Subscription · Plus');
  });

  it('prefers the live Codex quota plan over a stale identity plan', () => {
    renderPage({
      providers: [
        provider({
          id: 'openai-codex',
          name: 'ChatGPT Plus/Pro (Codex)',
          accounts: [
            {
              account: 'acct-codex',
              chatgptPlanType: 'pro',
              expiresAt: null,
              updatedAt: Date.now(),
              healthy: true,
              priority: 50,
              schedulable: true,
              proxy: null,
              models: ['gpt-5.6-sol'],
            },
          ],
        }),
      ],
      usage: [],
      quota: [
        {
          providerId: 'openai-codex',
          account: 'acct-codex',
          windows: [],
          capturedAt: Date.now(),
          source: 'codex',
          usageLimitedUntilMs: null,
          resetCredits: null,
          planType: 'plus',
        },
      ],
    });

    const row = screen.getByTestId('provider-account-row');
    expect(within(row).getByTestId('provider-type-cell')).toHaveTextContent('Subscription · Plus');
    expect(hoverTooltip(within(row).getByText('acct-codex'))).toContain('Plan: Plus');
  });

  it('labels Codex quota windows by their real duration across plan shapes', () => {
    const capturedAt = Date.now();
    renderPage({
      providers: [
        provider({
          id: 'openai-codex',
          name: 'Codex',
          accounts: [
            {
              account: 'acct-codex',
              chatgptPlanType: 'pro',
              expiresAt: null,
              updatedAt: Date.now(),
              healthy: true,
              priority: 50,
              schedulable: true,
              proxy: null,
              models: ['gpt-5.6-sol'],
            },
          ],
        }),
      ],
      usage: [],
      quota: [
        {
          providerId: 'openai-codex',
          account: 'acct-codex',
          windows: [
            {
              // Some live plans now expose their weekly allowance as `primary`.
              key: 'primary',
              usedPercent: 7,
              resetsAtMs: Date.now() + 6 * 86_400_000,
              windowMinutes: 10_080,
            },
            {
              // Live headers emit this already-expired zero-usage placeholder.
              key: 'secondary',
              usedPercent: 0,
              resetsAtMs: capturedAt,
              windowMinutes: null,
            },
          ],
          capturedAt,
          source: 'codex-headers',
          usageLimitedUntilMs: null,
          resetCredits: 2,
          planType: 'pro',
        },
      ],
    });

    const quotaCell = within(screen.getByTestId('provider-account-row')).getByTestId(
      'provider-quota-cell',
    );
    expect(within(quotaCell).getByText('Weekly')).toBeInTheDocument();
    expect(within(quotaCell).queryByText('Secondary')).not.toBeInTheDocument();
    expect(within(quotaCell).queryByText('5h')).not.toBeInTheDocument();
  });

  it('does not reserve subscription-detail space when Codex claims are absent', () => {
    renderPage({
      providers: [
        provider({
          id: 'openai-codex',
          name: 'Codex',
          accounts: [
            {
              account: 'acct-codex',
              expiresAt: null,
              updatedAt: Date.now(),
              healthy: true,
              priority: 50,
              schedulable: true,
              proxy: null,
              models: ['gpt-5.6-sol'],
            },
          ],
        }),
      ],
      usage: [],
      quota: [],
    });

    const title = hoverTooltip(
      within(screen.getByTestId('provider-account-row')).getByText('acct-codex'),
    );
    expect(title).not.toContain('ChatGPT ID');
    expect(title).not.toContain('FedRAMP');
  });

  it('adds and saves a custom model id in manual mode', async () => {
    getAccountModels.mockResolvedValue({
      available: ['gpt-5.6-sol', 'gpt-5.6-terra'],
      enabled: ['gpt-5.6-sol'],
      canPull: true,
      modelsMode: 'auto',
    });
    renderPage({
      providers: [
        provider({
          id: 'openai-codex',
          name: 'Codex',
          accounts: [
            {
              account: 'acct-codex',
              expiresAt: null,
              updatedAt: Date.now(),
              healthy: true,
              priority: 50,
              schedulable: true,
              proxy: null,
              models: ['gpt-5.6-sol', 'gpt-5.6-terra'],
            },
          ],
        }),
      ],
      usage: [],
      quota: [],
    });

    await fireEvent.click(
      within(await openMenu(screen.getByTestId('provider-account-row'))).getByRole('button', {
        name: /manage/i,
      }),
    );

    const dialog = screen.getByRole('dialog', { name: /manage account/i });
    const automatic = await within(dialog).findByRole('radio', { name: /automatic/i });
    const manual = within(dialog).getByRole('radio', { name: /manual/i });
    expect(automatic).toBeChecked();
    expect(within(dialog).queryByPlaceholderText('Add a model id…')).not.toBeInTheDocument();
    expect(within(dialog).getByText('gpt-5.6-terra')).toBeInTheDocument();

    await fireEvent.click(manual);

    expect(manual).toBeChecked();
    expect(within(dialog).getByPlaceholderText('Add a model id…')).toBeInTheDocument();
    expect(
      within(dialog).getByRole('button', { name: 'Pull from provider (2)' }),
    ).toBeInTheDocument();

    await fireEvent.input(within(dialog).getByPlaceholderText('Add a model id…'), {
      target: { value: 'gpt-6-astra' },
    });
    await fireEvent.click(within(dialog).getByRole('button', { name: /^add$/i }));

    await fireEvent.click(within(dialog).getByRole('button', { name: /^save$/i }));

    await waitFor(() =>
      expect(setAccountModels).toHaveBeenCalledWith('openai-codex', 'acct-codex', {
        mode: 'manual',
        models: ['gpt-5.6-sol', 'gpt-6-astra'],
      }),
    );
  });

  it('updates the global account selection strategy', async () => {
    renderPage();

    await chooseValue(screen.getByLabelText('Account usage strategy'), 'use_expiring');

    await waitFor(() => expect(setSelectionStrategy).toHaveBeenCalledWith('use_expiring'));
    expect(invalidateAllMock).toHaveBeenCalledTimes(1);
  });

  it('renders the shared refresh control with auto-refresh intervals', async () => {
    renderPage();

    await fireEvent.click(screen.getByTestId('refresh-now'));
    await waitFor(() => expect(requestOAuthRefresh).toHaveBeenCalledOnce());
    await waitFor(() => expect(getOAuthOverview).toHaveBeenCalledOnce());
    expect(invalidateAllMock).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByTestId('refresh-toggle'));
    expect(screen.getByTestId('refresh-menu')).toBeInTheDocument();
    expect(screen.getByTestId('refresh-interval-10')).toHaveTextContent('10s');
  });

  it('automatically requests one upstream refresh when the cached quota is one hour old', async () => {
    vi.useFakeTimers();
    try {
      const now = Date.UTC(2026, 7, 25, 15, 0);
      vi.setSystemTime(now);
      renderPage({
        quota: [
          {
            ...quota[0]!,
            capturedAt: now - 60 * 60_000,
          },
        ],
      });

      await vi.advanceTimersByTimeAsync(0);

      expect(requestOAuthRefresh).toHaveBeenCalledOnce();
      expect(getOAuthOverview).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('treats a missing quota snapshot for a quota provider as stale', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.UTC(2026, 7, 25, 15, 0));
      renderPage({ quota: [] });

      await vi.advanceTimersByTimeAsync(0);

      expect(requestOAuthRefresh).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a failed background refresh inline and in the active language, not as a page banner', async () => {
    const { setLocale } = await import('$lib/i18n');
    await setLocale('en');
    requestOAuthRefresh.mockRejectedValue(new TypeError('Failed to fetch'));
    renderPage({ quota: [] });

    // The refresh starts on its own (stale quota), so nothing was clicked.
    const inline = await screen.findByTestId('provider-refresh-problem');
    expect(inline).toHaveTextContent('Cannot reach the gateway');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    // The text was produced while English was active; it must follow the language switch.
    await setLocale('zh-hans');
    try {
      await waitFor(() =>
        expect(screen.getByTestId('provider-refresh-problem')).toHaveTextContent(
          '无法连接到网关，请检查网络后重试',
        ),
      );
      expect(screen.getByTestId('provider-refresh-problem')).not.toHaveTextContent('Cannot reach');
    } finally {
      await setLocale('en');
    }
  });

  it('waits for a stale background tab to become visible before refreshing upstream', async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      const now = Date.UTC(2026, 7, 25, 15, 0);
      vi.setSystemTime(now);
      renderPage({
        quota: [
          {
            ...quota[0]!,
            capturedAt: now - 60 * 60_000,
          },
        ],
      });

      await vi.advanceTimersByTimeAsync(0);
      expect(requestOAuthRefresh).not.toHaveBeenCalled();

      visibility.mockReturnValue('visible');
      await fireEvent(document, new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(requestOAuthRefresh).toHaveBeenCalledOnce();
    } finally {
      visibility.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps a fresh quota cache until its one-hour freshness window expires', async () => {
    vi.useFakeTimers();
    try {
      const now = Date.UTC(2026, 7, 25, 15, 0);
      vi.setSystemTime(now);
      renderPage({
        quota: [
          {
            ...quota[0]!,
            capturedAt: now,
          },
        ],
      });

      await vi.advanceTimersByTimeAsync(60 * 60_000 - 1);
      expect(requestOAuthRefresh).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(requestOAuthRefresh).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the latest cached data after the queued refresh completes', async () => {
    const refreshedAt = Date.now();
    getOAuthOverview.mockResolvedValue({
      configured: true,
      selectionStrategy: 'balanced',
      providers: [provider()],
      usage: [{ ...usage[0]!, requests: 99 }],
      quota,
      refresh: {
        ...idleRefresh,
        state: 'succeeded',
        jobId: 'refresh-1',
        requestedAt: refreshedAt - 100,
        startedAt: refreshedAt - 80,
        finishedAt: refreshedAt,
        lastSuccessAt: refreshedAt,
        nextAllowedAt: refreshedAt + 90_000,
      },
    } satisfies OAuthOverview);
    renderPage();

    await fireEvent.click(screen.getByTestId('refresh-now'));

    await waitFor(() => expect(screen.getByTestId('provider-calls-cell')).toHaveTextContent('99'));
    expect(screen.getByTestId('provider-refresh-status')).toHaveTextContent(
      'refresh available again in 1.5min',
    );
  });

  it('does not enqueue a second automatic refresh after a manual refresh of stale data', async () => {
    vi.useFakeTimers();
    try {
      const now = Date.UTC(2026, 7, 25, 15, 0);
      vi.setSystemTime(now);
      renderPage({
        quota: [
          {
            ...quota[0]!,
            capturedAt: now - 60 * 60_000,
          },
        ],
      });

      await fireEvent.click(screen.getByTestId('refresh-now'));
      await vi.advanceTimersByTimeAsync(0);

      expect(requestOAuthRefresh).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps timer-driven auto refresh cache-only', async () => {
    vi.useFakeTimers();
    try {
      renderPage();
      await fireEvent.click(screen.getByTestId('refresh-toggle'));
      await fireEvent.click(screen.getByTestId('refresh-interval-5'));
      await vi.advanceTimersByTimeAsync(5000);

      expect(getOAuthOverview).toHaveBeenCalledOnce();
      expect(requestOAuthRefresh).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('labels the Claude scoped weekly Fable quota window when it is one of the two tightest', () => {
    renderPage({
      quota: [
        {
          providerId: 'anthropic',
          account: 'acct-claude',
          windows: [
            { key: '5h', usedPercent: 3, resetsAtMs: Date.now() + 3_600_000, windowMinutes: null },
            {
              key: '7d',
              usedPercent: 2,
              resetsAtMs: Date.now() + 86_400_000,
              windowMinutes: null,
            },
            {
              key: '7d-fable',
              usedPercent: 25,
              resetsAtMs: Date.now() + 86_400_000,
              windowMinutes: null,
            },
          ],
          capturedAt: Date.now(),
          source: 'anthropic',
          usageLimitedUntilMs: null,
        },
      ],
    });

    const row = screen.getByTestId('provider-account-row');
    const quotaCell = within(row).getByTestId('provider-quota-cell');
    expect(within(quotaCell).getByText('7d · Fable')).toBeInTheDocument();
    expect(within(quotaCell).getByText('25% used')).toBeInTheDocument();
  });

  it('uses the saturated quota window as the rate-limit recovery source', () => {
    const now = Date.now();
    renderPage({
      quota: [
        {
          providerId: 'anthropic',
          account: 'acct-claude',
          windows: [
            { key: '5h', usedPercent: 0, resetsAtMs: now + 30 * 60_000, windowMinutes: null },
            {
              key: '7d',
              usedPercent: 100,
              resetsAtMs: now + 8 * 60 * 60_000 + 11 * 60_000,
              windowMinutes: null,
            },
          ],
          capturedAt: now,
          source: 'anthropic',
          usageLimitedUntilMs: now + 60_000,
        },
      ],
    });

    const row = screen.getByTestId('provider-account-row');
    expect(within(row).getByText('Rate limited')).toBeInTheDocument();
    expect(within(row).getByText(/7d.*auto-recovers in 8h/i)).toBeInTheDocument();
  });

  it('uses a near-full 5h quota window over the generic 429 fallback', () => {
    const now = Date.now();
    renderPage({
      quota: [
        {
          providerId: 'anthropic',
          account: 'acct-claude',
          windows: [
            {
              key: '5h',
              usedPercent: 98,
              resetsAtMs: now + 2 * 60 * 60_000 + 57 * 60_000,
              windowMinutes: null,
            },
            {
              key: '7d',
              usedPercent: 61,
              resetsAtMs: now + 5 * 86_400_000 + 10 * 60 * 60_000,
              windowMinutes: null,
            },
            {
              key: '7d-sonnet',
              usedPercent: 37,
              resetsAtMs: now + 5 * 86_400_000 + 10 * 60 * 60_000,
              windowMinutes: null,
            },
          ],
          capturedAt: now,
          source: 'anthropic',
          usageLimitedUntilMs: now + 60_000,
        },
      ],
    });

    const row = screen.getByTestId('provider-account-row');
    expect(within(row).getByText('Rate limited')).toBeInTheDocument();
    expect(within(row).getByText(/5h.*auto-recovers in 2h/i)).toBeInTheDocument();
    expect(within(row).queryByText(/auto-recovers in 0m/i)).not.toBeInTheDocument();
  });

  it('does not treat saturated scoped Claude model windows as a global account limit', () => {
    const now = Date.now();
    renderPage({
      quota: [
        {
          providerId: 'anthropic',
          account: 'acct-claude',
          windows: [
            { key: '5h', usedPercent: 8, resetsAtMs: now + 3 * 60 * 60_000, windowMinutes: null },
            {
              key: '7d',
              usedPercent: 75,
              resetsAtMs: now + 2 * 86_400_000,
              windowMinutes: null,
            },
            {
              key: '7d-fable',
              usedPercent: 100,
              resetsAtMs: now + 2 * 86_400_000,
              windowMinutes: null,
            },
            {
              key: '7d-sonnet',
              usedPercent: 100,
              resetsAtMs: now + 2 * 86_400_000,
              windowMinutes: null,
            },
          ],
          capturedAt: now,
          source: 'anthropic',
          usageLimitedUntilMs: now + 2 * 86_400_000,
        },
      ],
    });

    const row = screen.getByTestId('provider-account-row');
    expect(within(row).getByText('7d · Fable')).toBeInTheDocument();
    expect(within(row).getAllByText('100% used')).toHaveLength(2);
    expect(within(row).queryByText('Rate limited')).not.toBeInTheDocument();
  });

  it('does not mark a healthy account rate-limited from a near-full window alone', () => {
    const now = Date.now();
    renderPage({
      quota: [
        {
          providerId: 'anthropic',
          account: 'acct-claude',
          windows: [
            {
              key: '5h',
              usedPercent: 98,
              resetsAtMs: now + 2 * 60 * 60_000 + 57 * 60_000,
              windowMinutes: null,
            },
          ],
          capturedAt: now,
          source: 'anthropic',
          usageLimitedUntilMs: null,
        },
      ],
    });

    const row = screen.getByTestId('provider-account-row');
    expect(within(row).getByText('98% used')).toBeInTheDocument();
    expect(within(row).queryByText('Rate limited')).not.toBeInTheDocument();
  });

  it('does not render the local retry action for a rate-limited Anthropic account', () => {
    const now = Date.now();
    renderPage({
      quota: [
        {
          providerId: 'anthropic',
          account: 'acct-claude',
          windows: [
            {
              key: '5h',
              usedPercent: 100,
              resetsAtMs: now + 2 * 60 * 60_000,
              windowMinutes: null,
            },
          ],
          capturedAt: now,
          source: 'anthropic',
          usageLimitedUntilMs: now + 2 * 60 * 60_000,
        },
      ],
    });

    const row = screen.getByTestId('provider-account-row');
    expect(within(row).getByText('Rate limited')).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /reset usage/i })).not.toBeInTheDocument();
    expect(resetUsageLimit).not.toHaveBeenCalled();
  });

  it('shows the same columns for every account and tucks rare actions into a row menu', async () => {
    renderPage({
      providers: [
        provider({
          accounts: [
            {
              account: 'acct-copilot',
              expiresAt: null,
              updatedAt: Date.now(),
              healthy: true,
              priority: 50,
              schedulable: true,
              proxy: null,
              models: ['m1'],
            },
          ],
        }),
      ],
      usage: [{ ...usage[0]!, account: 'acct-copilot' }],
      quota: [{ ...quota[0]!, account: 'acct-copilot' }],
    });
    expect(
      screen.getAllByRole('columnheader').map((h) => h.textContent?.replace(/[↑↓]/g, '').trim()),
    ).toEqual(['Account', 'Usage', 'Quota and balance', 'Priority', 'Enabled', 'More actions']);
    const row = screen.getByTestId('provider-account-row');
    // Status and connection sit under the account, not in their own columns.
    const accountCell = within(row).getByTestId('provider-account-cell');
    expect(within(accountCell).getByTestId('provider-status-cell')).toHaveTextContent('Normal');
    const trigger = within(row).getByTestId('provider-actions');
    expect(trigger).toHaveAccessibleName('More actions');
    // The row is one switch + one menu; Test, Manage and the rare actions live in the menu.
    const menu = await openMenu(row);
    expect(within(menu).getByRole('button', { name: 'Test' })).toBeInTheDocument();
    expect(within(menu).getByRole('button', { name: 'Manage' })).toBeInTheDocument();
    expect(within(menu).getByRole('button', { name: /disconnect/i })).toBeInTheDocument();
    expect(within(row).queryByTestId('provider-connection-cell')).not.toBeInTheDocument();
  });

  it('keeps the model list in the account tooltip', () => {
    renderPage({
      providers: [
        provider({
          accounts: [
            {
              account: 'acct-copilot',
              expiresAt: null,
              updatedAt: Date.now(),
              healthy: true,
              priority: 50,
              schedulable: true,
              proxy: null, // direct connection
              models: ['m1', 'm2', 'm3', 'm4', 'm5'], // 5 > cap of 3 → "+2"
            },
          ],
        }),
      ],
    });
    const row = screen.getByTestId('provider-account-row');
    expect(within(row).queryByText('m4')).not.toBeInTheDocument();
    expect(hoverTooltip(within(row).getByText('acct-copilot'))).toContain('m1, m2, m3, m4, m5');
  });

  it('shows the OAuth warning without hiding the unified add-provider entry', () => {
    renderPage({ configured: false });

    expect(screen.getByText(/OAuth login is disabled/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add provider' })).toBeEnabled();
  });

  it('toggles schedulability through the scheduling endpoint', async () => {
    renderPage();
    const checkbox = within(screen.getByTestId('provider-account-row')).getByRole('switch', {
      name: 'Schedulable',
    });

    await fireEvent.click(checkbox);

    await waitFor(() =>
      expect(setAccountSchedule).toHaveBeenCalledWith('anthropic', 'acct-claude', {
        schedulable: false,
      }),
    );
    expect(invalidateAllMock).toHaveBeenCalledTimes(1);
  });

  it('marks credential-failed accounts as needing sign-in', async () => {
    renderPage({
      providers: [
        provider({
          accounts: [
            {
              account: 'acct-claude',
              expiresAt: null,
              updatedAt: Date.now(),
              healthy: false,
              credentialFailed: true,
              priority: 10,
              schedulable: false,
              fastMode: false,
              proxy: null,
              models: ['claude-opus-4-6'],
            },
          ],
        }),
      ],
    });
    const row = screen.getByTestId('provider-account-row');
    expect(within(row).getByTestId('provider-status-cell')).toHaveTextContent('Needs sign-in');
    expect(within(row).getByRole('switch', { name: 'Schedulable' })).toBeDisabled();
    expect(within(row).getByRole('button', { name: /^reconnect$/i })).toBeInTheDocument();
    expect(setAccountSchedule).not.toHaveBeenCalled();
  });

  it('offers reconnect for unhealthy accounts and starts that account flow', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    renderPage({
      providers: [
        provider({
          accounts: [
            {
              account: 'acct-claude',
              expiresAt: null,
              updatedAt: Date.now(),
              healthy: false,
              priority: 10,
              schedulable: false,
              proxy: null,
              models: ['claude-opus-4-6'],
            },
          ],
        }),
      ],
    });

    const row = screen.getByTestId('provider-account-row');
    await fireEvent.click(within(row).getByRole('button', { name: /^reconnect$/i }));

    await waitFor(() =>
      expect(startManualPaste).toHaveBeenCalledWith('anthropic', undefined, 'acct-claude'),
    );
    expect(screen.getByRole('heading', { name: 'Reconnect subscription' })).toBeInTheDocument();
  });

  it('opens the Test dialog seeded with the account’s routable models', async () => {
    renderPage();
    const row = screen.getByTestId('provider-account-row');

    await clickTest(row);

    const dialog = screen.getByRole('dialog', { name: /test connection/i });
    expect(within(dialog).getByText('acct-claude')).toBeInTheDocument();
    // The picker offers the row's effective models; the first is selected by default.
    expect(within(dialog).getByRole('combobox', { name: /^model$/i })).toHaveValue(
      'claude-opus-4-6',
    );
    expect(dialog.querySelector('option[value="claude-opus-4-6"]')).not.toBeNull();
    expect(within(dialog).getByRole('button', { name: /run test/i })).toBeInTheDocument();
  });

  it('keeps Grok media aliases out of the chat connectivity test', async () => {
    renderPage({
      providers: [
        provider({
          id: 'xai',
          accounts: [
            {
              account: 'media',
              expiresAt: null,
              updatedAt: Date.now(),
              healthy: true,
              priority: 50,
              schedulable: true,
              proxy: null,
              models: [
                'grok-4.5',
                'grok-imagine-image',
                'grok-imagine-image-quality',
                'grok-imagine-video-1.5-preview',
                'grok-imagine-video',
              ],
            },
          ],
        }),
      ],
      usage: [],
      quota: [],
    });

    await clickTest(screen.getByTestId('provider-account-row'));
    const dialog = screen.getByRole('dialog', { name: /test connection/i });
    expect(dialog.querySelector('option[value="grok-4.5"]')).not.toBeNull();
    expect(dialog.querySelector('option[value="grok-imagine-image"]')).toBeNull();
    expect(dialog.querySelector('option[value="grok-imagine-image-quality"]')).toBeNull();
    expect(dialog.querySelector('option[value="grok-imagine-video-1.5-preview"]')).toBeNull();
    expect(dialog.querySelector('option[value="grok-imagine-video"]')).toBeNull();
  });

  it('streams the test reply through the gateway and reports success', async () => {
    streamAccountTest.mockImplementation(async function* () {
      yield { type: 'content', text: 'Hello' };
      yield { type: 'content', text: ' there' };
      yield { type: 'done', durationMs: 1200 };
    });
    renderPage();
    await clickTest(screen.getByTestId('provider-account-row'));
    const dialog = screen.getByRole('dialog', { name: /test connection/i });

    await fireEvent.click(within(dialog).getByRole('button', { name: /run test/i }));

    await waitFor(() =>
      expect(streamAccountTest).toHaveBeenCalledWith(
        'anthropic',
        { account: 'acct-claude', model: 'claude-opus-4-6', prompt: undefined },
        expect.any(AbortSignal),
      ),
    );
    await waitFor(() =>
      expect(within(dialog).getByTestId('test-response')).toHaveTextContent('Hello there'),
    );
    expect(within(dialog).getByText('Success')).toBeInTheDocument();
    expect(within(dialog).getByText('Done in 1.2s')).toBeInTheDocument();

    await fireEvent.click(within(dialog).getByRole('button', { name: /close/i }));

    expect(screen.queryByRole('dialog', { name: /test connection/i })).not.toBeInTheDocument();
  });

  it('tests a custom model id without adding it to the account allowlist', async () => {
    streamAccountTest.mockImplementation(async function* () {
      yield { type: 'done', durationMs: 100 };
    });
    renderPage();
    await clickTest(screen.getByTestId('provider-account-row'));
    const dialog = screen.getByRole('dialog', { name: /test connection/i });

    await fireEvent.input(within(dialog).getByRole('combobox', { name: /^model$/i }), {
      target: { value: 'gpt-6-astra' },
    });
    await fireEvent.click(within(dialog).getByRole('button', { name: /run test/i }));

    await waitFor(() =>
      expect(streamAccountTest).toHaveBeenCalledWith(
        'anthropic',
        { account: 'acct-claude', model: 'gpt-6-astra', prompt: undefined },
        expect.any(AbortSignal),
      ),
    );
  });

  it('confirms and disconnects a stored account credential', async () => {
    renderPage();
    await fireEvent.click(
      within(await openMenu(screen.getByTestId('provider-account-row'))).getByRole('button', {
        name: /disconnect/i,
      }),
    );

    const dialog = screen.getByRole('dialog', { name: /confirm disconnect/i });
    await fireEvent.click(within(dialog).getByRole('button', { name: /^disconnect$/i }));

    await waitFor(() => expect(logoutOAuth).toHaveBeenCalledWith('anthropic', 'acct-claude'));
    expect(invalidateAllMock).toHaveBeenCalledTimes(1);
  });

  // ── Codex "Reset limit" (rate-limit reset credit) ──────────────────────────
  // One Codex account + a quota snapshot carrying the live reset-credit count.
  function renderCodex(
    resetCredits: number | null,
    autoReset = false,
    weeklyUsedPercent = 95,
    rateLimitReachedType: OAuthQuotaSnapshot['rateLimitReachedType'] = 'rate_limit_reached',
  ) {
    renderPage({
      providers: [
        provider({
          id: 'openai-codex',
          name: 'Codex',
          accounts: [
            {
              account: 'acct-codex',
              expiresAt: null,
              updatedAt: Date.now(),
              healthy: true,
              priority: 50,
              schedulable: true,
              autoReset,
              fastMode: false,
              proxy: null,
              models: ['gpt-5.5'],
            },
          ],
        }),
      ],
      usage: [],
      quota: [
        {
          providerId: 'openai-codex',
          account: 'acct-codex',
          windows: [
            {
              key: 'primary',
              usedPercent: 80,
              resetsAtMs: Date.now() + 3_600_000,
              windowMinutes: 300,
            },
            {
              key: 'secondary',
              usedPercent: weeklyUsedPercent,
              resetsAtMs: Date.now() + 3 * 86_400_000,
              windowMinutes: 10_080,
            },
          ],
          capturedAt: Date.now(),
          source: 'codex',
          usageLimitedUntilMs: null,
          resetCredits,
          planType: 'pro',
          credits: { hasCredits: true, unlimited: false, balance: '9.99' },
          rateLimitReachedType,
          resetCreditDetails: [
            {
              id: 'credit-1',
              resetType: 'codexRateLimits',
              status: 'available',
              grantedAt: Math.floor(Date.now() / 1000),
              expiresAt: Math.floor(Date.now() / 1000) + 86_400,
              title: 'Full reset',
              description: 'Restore Codex rate limits',
            },
          ],
        },
      ],
    });
  }

  function renderCodexCooldown(
    windows: OAuthQuotaSnapshot['windows'],
    usageLimitedUntilMs: number,
  ) {
    renderPage({
      providers: [
        provider({
          id: 'openai-codex',
          name: 'Codex',
          accounts: [
            {
              account: 'acct-codex',
              expiresAt: null,
              updatedAt: Date.now(),
              healthy: true,
              priority: 50,
              schedulable: true,
              autoReset: false,
              fastMode: false,
              proxy: null,
              models: ['gpt-5.5'],
            },
          ],
        }),
      ],
      usage: [],
      quota: [
        {
          providerId: 'openai-codex',
          account: 'acct-codex',
          windows,
          capturedAt: Date.now(),
          source: 'codex',
          usageLimitedUntilMs,
          resetCredits: 2,
        },
      ],
    });
  }

  it('recognizes a duration-backed primary window as the Codex weekly allowance', async () => {
    renderCodexCooldown(
      [
        {
          key: 'primary',
          usedPercent: 95,
          resetsAtMs: Date.now() + 3 * 86_400_000,
          windowMinutes: 10_080,
        },
      ],
      Date.now() + 60_000,
    );

    const row = screen.getByTestId('provider-account-row');
    expect(
      within(await openMenu(row)).getByRole('button', { name: /reset limit \(2\)/i }),
    ).toBeEnabled();
  });

  it('does not show a local retry action for a Codex account still blocked by a quota window', () => {
    const now = Date.now();
    renderCodexCooldown(
      [
        {
          key: 'primary',
          usedPercent: 100,
          resetsAtMs: now + 2 * 60 * 60_000,
          windowMinutes: 300,
        },
        {
          key: 'secondary',
          usedPercent: 95,
          resetsAtMs: now + 3 * 86_400_000,
          windowMinutes: 10_080,
        },
      ],
      now + 2 * 60 * 60_000,
    );

    const row = screen.getByTestId('provider-account-row');
    expect(within(row).getByText('Rate limited')).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /retry account/i })).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /reset usage/i })).not.toBeInTheDocument();
  });

  it('shows a local retry action only for a Codex cooldown without an active quota window', async () => {
    resetUsageLimit.mockResolvedValue(undefined);
    const now = Date.now();
    renderCodexCooldown(
      [
        {
          key: 'primary',
          usedPercent: 54,
          resetsAtMs: now + 2 * 60 * 60_000,
          windowMinutes: 300,
        },
        {
          key: 'secondary',
          usedPercent: 42,
          resetsAtMs: now + 3 * 86_400_000,
          windowMinutes: 10_080,
        },
      ],
      now + 60_000,
    );

    const row = screen.getByTestId('provider-account-row');
    const button = within(await openMenu(row)).getByRole('button', { name: /retry account/i });
    expect(button).toHaveAttribute('title', 'Clear Helm local cooldown and try this account again');
    expect(within(row).queryByRole('button', { name: /reset usage/i })).not.toBeInTheDocument();

    await fireEvent.click(button);

    await waitFor(() => expect(resetUsageLimit).toHaveBeenCalledWith('openai-codex', 'acct-codex'));
    expect(invalidateAllMock).toHaveBeenCalledTimes(1);
  });

  it('confirms before consuming a Codex reset credit, then refreshes on success', async () => {
    consumeCodexResetCredit.mockResolvedValue({
      code: 'reset',
      outcome: 'reset',
      windowsReset: 2,
      redeemRequestId: 'idem-1',
    });
    renderCodex(2);
    const row = screen.getByTestId('provider-account-row');
    // Every balance fact is shown in the list: credits, reset credits, reached limit.
    const quotaCell = within(row).getByTestId('provider-quota-cell');
    expect(quotaCell).toHaveTextContent(/Reset credits\s*2/);
    expect(quotaCell).toHaveTextContent(/Credits\s*9\.99/);
    expect(quotaCell).toHaveTextContent('Rate limit reached');
    expect(within(row).getByTestId('provider-type-cell')).toHaveTextContent('Subscription · Pro');

    // Clicking the row button only OPENS the confirm dialog — no consume yet (the
    // credit is a scarce, irreversible spend; a single click must never trigger it).
    const resetBtn = within(await openMenu(row)).getByRole('button', {
      name: /reset limit \(2\)/i,
    });
    expect(resetBtn).toBeEnabled();
    await fireEvent.click(resetBtn);
    expect(consumeCodexResetCredit).not.toHaveBeenCalled();

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Full reset')).toBeInTheDocument();
    // Confirm from WITHIN the dialog (its button reads just "Reset limit").
    await fireEvent.click(within(dialog).getByRole('button', { name: /^reset limit$/i }));

    await waitFor(() =>
      expect(consumeCodexResetCredit).toHaveBeenCalledWith(
        'openai-codex',
        'acct-codex',
        expect.objectContaining({
          creditId: 'credit-1',
          idempotencyKey: expect.any(String),
        }),
      ),
    );
    expect(invalidateAllMock).toHaveBeenCalledTimes(1);
    expect(setAccountSchedule).toHaveBeenCalledWith('openai-codex', 'acct-codex', {
      autoReset: false,
    });
    // Success banner reflects how many windows were restored.
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Reset 2 window(s)'));
    // Dialog is dismissed after a successful reset.
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('does not show success or save auto-reset when there is nothing to reset', async () => {
    consumeCodexResetCredit.mockResolvedValue({
      code: 'nothing_to_reset',
      outcome: 'nothingToReset',
      windowsReset: 0,
      redeemRequestId: 'idem-1',
    });
    renderCodex(2);
    const row = screen.getByTestId('provider-account-row');
    await fireEvent.click(
      within(await openMenu(row)).getByRole('button', { name: /reset limit \(2\)/i }),
    );

    const dialog = screen.getByRole('dialog');
    await fireEvent.click(within(dialog).getByTestId('reset-auto-reset-toggle'));
    await fireEvent.click(within(dialog).getByRole('button', { name: /^reset limit$/i }));

    await waitFor(() => expect(consumeCodexResetCredit).toHaveBeenCalled());
    expect(setAccountSchedule).not.toHaveBeenCalled();
    expect(invalidateAllMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('No rate-limit window needed resetting');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('refreshes quota after noCredit so stale positive credit is not left on screen', async () => {
    consumeCodexResetCredit.mockResolvedValue({
      code: 'no_credit',
      outcome: 'noCredit',
      windowsReset: 0,
      redeemRequestId: 'idem-1',
    });
    renderCodex(2);
    const row = screen.getByTestId('provider-account-row');
    await fireEvent.click(
      within(await openMenu(row)).getByRole('button', { name: /reset limit \(2\)/i }),
    );

    const dialog = screen.getByRole('dialog');
    await fireEvent.click(within(dialog).getByTestId('reset-auto-reset-toggle'));
    await fireEvent.click(within(dialog).getByRole('button', { name: /^reset limit$/i }));

    await waitFor(() => expect(consumeCodexResetCredit).toHaveBeenCalled());
    expect(setAccountSchedule).not.toHaveBeenCalled();
    expect(invalidateAllMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('No reset credits available');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('shows reset success and saves auto-reset for alreadyRedeemed', async () => {
    consumeCodexResetCredit.mockResolvedValue({
      code: 'already_redeemed',
      outcome: 'alreadyRedeemed',
      windowsReset: 0,
      redeemRequestId: 'idem-1',
    });
    renderCodex(2);
    const row = screen.getByTestId('provider-account-row');
    await fireEvent.click(
      within(await openMenu(row)).getByRole('button', { name: /reset limit \(2\)/i }),
    );

    const dialog = screen.getByRole('dialog');
    await fireEvent.click(within(dialog).getByTestId('reset-auto-reset-toggle'));
    await fireEvent.click(within(dialog).getByRole('button', { name: /^reset limit$/i }));

    await waitFor(() =>
      expect(setAccountSchedule).toHaveBeenCalledWith('openai-codex', 'acct-codex', {
        autoReset: true,
      }),
    );
    expect(invalidateAllMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveTextContent('Reset completed successfully');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('renders active model-scoped limits and the individual monthly credit limit', () => {
    renderPage({
      providers: [
        provider({
          id: 'openai-codex',
          name: 'Codex',
          accounts: [
            {
              account: 'acct-codex',
              expiresAt: null,
              updatedAt: Date.now(),
              healthy: true,
              priority: 50,
              schedulable: true,
              autoReset: false,
              fastMode: false,
              proxy: null,
              models: ['gpt-5.6-luna'],
            },
          ],
        }),
      ],
      usage: [],
      quota: [
        {
          providerId: 'openai-codex',
          account: 'acct-codex',
          windows: [
            {
              key: 'codex_luna-primary',
              usedPercent: 88,
              resetsAtMs: Date.now() + 3_600_000,
              windowMinutes: 30,
              limitId: 'codex_luna',
              limitName: 'GPT-5.6-Codex-Luna',
            },
            {
              key: 'codex_spark-primary',
              usedPercent: 99,
              resetsAtMs: Date.now() + 7_200_000,
              windowMinutes: 30,
              limitId: 'codex_spark',
              limitName: 'GPT-5.6-Codex-Spark',
            },
          ],
          capturedAt: Date.now(),
          source: 'codex',
          usageLimitedUntilMs: null,
          resetCredits: 0,
          individualLimit: {
            limit: '25000',
            used: '8000',
            remainingPercent: 68,
            resetsAtMs: Date.now() + 86_400_000,
          },
        },
      ],
    });

    const row = screen.getByTestId('provider-account-row');
    const quotaCell = within(row).getByTestId('provider-quota-cell');
    expect(within(quotaCell).getByText('GPT-5.6-Codex-Luna · 30m')).toBeInTheDocument();
    expect(quotaCell).toHaveTextContent('GPT-5.6-Codex-Spark');
    expect(within(row).getByTestId('codex-individual-limit')).toHaveTextContent(
      '8,000 of 25,000 credits used',
    );
  });

  it('renders additional-limit names without fake usage bars when quota windows are absent', () => {
    renderPage({
      providers: [
        provider({
          id: 'openai-codex',
          name: 'Codex',
          accounts: [
            {
              account: 'acct-codex',
              expiresAt: null,
              updatedAt: Date.now(),
              healthy: true,
              priority: 50,
              schedulable: true,
              autoReset: false,
              fastMode: false,
              proxy: null,
              models: ['gpt-5.6-terra'],
            },
          ],
        }),
      ],
      usage: [],
      quota: [
        {
          providerId: 'openai-codex',
          account: 'acct-codex',
          windows: [],
          additionalLimits: [
            { limitId: 'codex_spark', limitName: 'GPT-5.6-Codex-Spark' },
            { limitId: 'codex_terra', limitName: 'GPT-5.6-Codex-Terra' },
          ],
          capturedAt: Date.now(),
          source: 'codex',
          usageLimitedUntilMs: null,
          resetCredits: null,
        },
      ],
    });

    const quotaCell = within(screen.getByTestId('provider-account-row')).getByTestId(
      'provider-quota-cell',
    );
    expect(quotaCell).toHaveTextContent(/Additional limits.*GPT-5.6-Codex-Terra/);
    expect(quotaCell).toHaveTextContent('GPT-5.6-Codex-Spark');
    expect(quotaCell.querySelector('.progress-track')).toBeNull();
    expect(within(quotaCell).queryByText('—')).not.toBeInTheDocument();
  });

  it('does not render the empty quota marker alongside Codex metadata', () => {
    renderPage({
      providers: [
        provider({
          id: 'openai-codex',
          name: 'Codex',
          accounts: [
            {
              account: 'acct-codex',
              expiresAt: null,
              updatedAt: Date.now(),
              healthy: true,
              priority: 50,
              schedulable: true,
              autoReset: false,
              fastMode: false,
              proxy: null,
              models: ['gpt-5.6-sol'],
            },
          ],
        }),
      ],
      usage: [],
      quota: [
        {
          providerId: 'openai-codex',
          account: 'acct-codex',
          windows: [],
          capturedAt: Date.now(),
          source: 'codex',
          usageLimitedUntilMs: null,
          resetCredits: null,
          planType: 'pro',
          credits: { hasCredits: true, unlimited: false, balance: '24524.0366637500' },
          rateLimitReachedType: 'rate_limit_reached',
        },
      ],
    });

    const quotaCell = within(screen.getByTestId('provider-account-row')).getByTestId(
      'provider-quota-cell',
    );
    expect(quotaCell).toHaveTextContent(/Credits\s*24524\.04/);
    expect(quotaCell).toHaveTextContent('Rate limit reached');
    expect(within(quotaCell).queryByText('—')).not.toBeInTheDocument();
  });

  it('shows a zero Codex credit balance', () => {
    renderPage({
      providers: [
        provider({
          id: 'openai-codex',
          name: 'Codex',
          accounts: [
            {
              account: 'acct-codex',
              expiresAt: null,
              updatedAt: Date.now(),
              healthy: true,
              priority: 50,
              schedulable: true,
              autoReset: false,
              fastMode: false,
              proxy: null,
              models: ['gpt-5.6-sol'],
            },
          ],
        }),
      ],
      usage: [],
      quota: [
        {
          providerId: 'openai-codex',
          account: 'acct-codex',
          windows: [],
          capturedAt: Date.now(),
          source: 'codex',
          usageLimitedUntilMs: null,
          resetCredits: null,
          planType: 'pro',
          credits: { hasCredits: false, unlimited: false, balance: '0.0000000000' },
        },
      ],
    });

    const quotaCell = within(screen.getByTestId('provider-account-row')).getByTestId(
      'provider-quota-cell',
    );
    // A zero balance is still a balance: show it rather than hide it.
    expect(quotaCell).toHaveTextContent(/Credits\s*0\.00/);
  });

  it('does NOT consume when the reset confirmation is cancelled', async () => {
    renderCodex(2);
    const row = screen.getByTestId('provider-account-row');
    await fireEvent.click(
      within(await openMenu(row)).getByRole('button', { name: /reset limit \(2\)/i }),
    );

    const dialog = screen.getByRole('dialog');
    await fireEvent.click(within(dialog).getByRole('button', { name: /cancel/i }));

    expect(consumeCodexResetCredit).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('does not persist auto-reset from the reset dialog when the consume fails', async () => {
    consumeCodexResetCredit.mockRejectedValue(new Error('no credits'));
    renderCodex(2);
    const row = screen.getByTestId('provider-account-row');
    await fireEvent.click(
      within(await openMenu(row)).getByRole('button', { name: /reset limit \(2\)/i }),
    );

    const dialog = screen.getByRole('dialog');
    await fireEvent.click(within(dialog).getByTestId('reset-auto-reset-toggle'));
    await fireEvent.click(within(dialog).getByRole('button', { name: /^reset limit$/i }));

    await waitFor(() => expect(consumeCodexResetCredit).toHaveBeenCalled());
    expect(setAccountSchedule).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('no credits');
  });

  it('disables "Reset limit" for a Codex account with no reset credits', async () => {
    renderCodex(0);
    const row = screen.getByTestId('provider-account-row');
    expect(
      within(await openMenu(row)).getByRole('button', { name: /reset limit/i }),
    ).toBeDisabled();
    expect(consumeCodexResetCredit).not.toHaveBeenCalled();
  });

  it('disables "Reset limit" until the Codex weekly window reaches 90%', async () => {
    renderCodex(2, false, 89);
    const row = screen.getByTestId('provider-account-row');
    const button = within(await openMenu(row)).getByRole('button', { name: /reset limit \(2\)/i });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute(
      'title',
      'Weekly usage must reach 90% before reset credits can be used',
    );
    expect(consumeCodexResetCredit).not.toHaveBeenCalled();
  });

  it('disables "Reset limit" when the reached type is a workspace credit or spend limit', async () => {
    renderCodex(2, false, 100, 'workspace_member_usage_limit_reached');
    const row = screen.getByTestId('provider-account-row');
    const button = within(await openMenu(row)).getByRole('button', { name: /reset limit \(2\)/i });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute(
      'title',
      'This limit cannot be restored with a Codex reset credit',
    );
  });

  it('does not render "Reset limit" for non-Codex accounts', () => {
    renderPage(); // default anthropic account
    const row = screen.getByTestId('provider-account-row');
    expect(within(row).queryByRole('button', { name: /reset limit/i })).not.toBeInTheDocument();
  });

  it('links the row to the account page, and a click on a control inside it never navigates', async () => {
    renderPage();
    const row = screen.getByTestId('provider-account-row');
    // The row link goes to the account page.
    expect(within(row).getByRole('link')).toHaveAttribute(
      'href',
      expect.stringContaining('/providers/'),
    );
    expect(rowName(row)).toBe('acct-claude');
    // Its own controls keep their own behaviour and never follow the link.
    const followed = vi.fn((event: Event) => event.preventDefault());
    within(row).getByRole('link').addEventListener('click', followed);
    await fireEvent.click(within(row).getByRole('switch', { name: 'Schedulable' }));
    expect(followed).not.toHaveBeenCalled();
  });

  it('keeps search, type filter and sort in the URL without reloading the page', async () => {
    const { replaceState } = await import('$app/navigation');
    stubOneKeyConnection();
    renderPage();
    await screen.findByTestId('key-provider-row');
    await fireEvent.input(screen.getByLabelText('Search providers'), {
      target: { value: 'claude' },
    });
    expect(vi.mocked(replaceState)).toHaveBeenLastCalledWith('?q=claude', {});
    await fireEvent.click(screen.getByRole('radio', { name: 'Subscription' }));
    expect(vi.mocked(replaceState)).toHaveBeenLastCalledWith('?q=claude&type=subscription', {});
    await chooseValue(screen.getByLabelText('Sort by'), 'used');
    expect(vi.mocked(replaceState)).toHaveBeenLastCalledWith(
      '?q=claude&type=subscription&sort=used&dir=desc',
      {},
    );
    // The direction can still be flipped, and that is in the URL too.
    await fireEvent.click(screen.getByTestId('provider-sort-dir'));
    expect(vi.mocked(replaceState)).toHaveBeenLastCalledWith(
      '?q=claude&type=subscription&sort=used',
      {},
    );
    expect(invalidateAllMock).not.toHaveBeenCalled();
  });

  it('lists subscription accounts in priority order with the lowest number first', () => {
    const base = provider();
    renderPage({
      providers: [
        provider({
          accounts: [
            { ...base.accounts[0], account: 'later', priority: 30 },
            { ...base.accounts[0], account: 'first', priority: 5 },
          ],
        }),
      ],
      usage: [],
      quota: [],
    });
    const names = screen.getAllByTestId('provider-account-row').map((row) => rowName(row));
    expect(names).toEqual(['first', 'later']);
  });

  it('opens an API key account editor from the row and pauses it from the switch', async () => {
    const original = vi.mocked(fetch).getMockImplementation()!;
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method && init.method !== 'GET') {
          calls.push({ url, method: init.method, body: JSON.parse(String(init.body)) });
          return Response.json({});
        }
        if (url === '/admin/api/api-key-pools')
          return Response.json({
            pools: [
              {
                id: 'openai',
                type: 'openai',
                configured: true,
                timezone: 'UTC',
                strategy: 'round_robin',
                models: ['m'],
                accounts: [
                  {
                    id: 'k1',
                    name: 'Key one',
                    mask: '••••1234',
                    enabled: true,
                    priority: 50,
                    models: null,
                    state: 'ready',
                    reason: null,
                    nextRetryAt: null,
                    probeUntil: null,
                    deniedModels: [],
                  },
                ],
                usage: [],
              },
            ],
          });
        return original(url, init);
      }),
    );
    renderPage();
    const row = await screen.findByTestId('key-provider-row');
    // The whole row opens the account's editor, where the priority lives.
    await fireEvent.click(within(row).getByTestId('provider-used-cell'));
    const dialog = await screen.findByRole('dialog', { name: /edit (api )?key account/i });
    expect(within(dialog).getByRole('spinbutton', { name: 'Priority' })).toHaveValue(50);
    await fireEvent.click(within(dialog).getByRole('button', { name: /cancel/i }));
    await fireEvent.click(within(row).getByRole('switch', { name: 'Schedulable' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        url: '/admin/api/api-key-pools/openai/accounts/k1',
        method: 'PATCH',
        body: { enabled: false },
      }),
    );
  });

  it('lists accounts grouped by vendor with a label row per group', () => {
    const claude = provider();
    renderPage({
      providers: [
        provider({
          id: 'openai-codex',
          name: 'ChatGPT Plus/Pro (Codex)',
          accounts: [
            { ...claude.accounts[0], account: 'codex-1' },
            { ...claude.accounts[0], account: 'codex-2' },
          ],
        }),
        claude,
      ],
      usage: [],
      quota: [],
    });
    const groups = screen.getAllByTestId('provider-family-row').map((r) => r.textContent ?? '');
    expect(groups[0]).toContain('Claude');
    expect(groups[1]).toContain('OpenAI');
    const names = screen.getAllByTestId('provider-account-row').map((r) => rowName(r));
    expect(names).toEqual(['acct-claude', 'codex-1', 'codex-2']);
  });

  it('draws no vendor row when every vendor holds one account', () => {
    const claude = provider();
    renderPage({
      providers: [
        provider({
          id: 'openai-codex',
          name: 'ChatGPT Plus/Pro (Codex)',
          accounts: [{ ...claude.accounts[0], account: 'codex-1' }],
        }),
        claude,
      ],
      usage: [],
      quota: [],
    });
    expect(screen.queryAllByTestId('provider-family-row')).toHaveLength(0);
    const names = screen.getAllByTestId('provider-account-row').map((r) => rowName(r));
    expect(names).toEqual(['acct-claude', 'codex-1']);
  });

  it('labels a Fable-only Claude reset as such and counts every available grant', async () => {
    const fable = (id: string) => ({
      id,
      label: 'Fable reset',
      resets_total: 1,
      resets_left: 1,
      ends_at: new Date(Date.now() + 86_400_000).toISOString(),
      clears: ['seven_day_overage_included'],
      paused: false,
      usable_now: true,
      use_requires_limit: false,
      blocking: [],
    });
    getAnthropicResetStatus.mockResolvedValue({
      eligible: true,
      at_limit: false,
      pending: false,
      next_grant_id: 'fable-a',
      grants: [fable('fable-a'), fable('fable-b')],
    });
    renderPage();
    const row = screen.getByTestId('provider-account-row');
    const action = await within(await openMenu(row)).findByRole('button', {
      name: /Reset Fable allowance/,
    });
    expect(within(action).getByTestId('anthropic-reset-meta')).toHaveTextContent(
      '2 resets remaining',
    );
    await waitFor(() =>
      expect(within(row).getByTestId('provider-quota-cell')).toHaveTextContent(/Fable resets\s*2/),
    );
    await fireEvent.click(action);
    const dialog = await screen.findByRole('dialog', { name: 'Confirm Reset Fable allowance' });
    expect(within(dialog).getByTestId('anthropic-reset-effect')).toHaveTextContent(
      'It does not reset the whole week.',
    );
  });

  describe('fleet summary and attention first', () => {
    function fleet() {
      const base = provider().accounts[0]!;
      const future = Date.now() + 2 * 3_600_000;
      const window = { key: '5h', resetsAtMs: future, windowMinutes: 300 };
      renderPage({
        providers: [
          provider({
            accounts: [
              { ...base, account: 'acct-fine', priority: 1 },
              { ...base, account: 'acct-limited', priority: 5 },
              { ...base, account: 'acct-paused', priority: 0, schedulable: false },
            ],
          }),
        ],
        usage: [],
        quota: [
          { ...quota[0]!, account: 'acct-fine', windows: [{ ...window, usedPercent: 20 }] },
          {
            ...quota[0]!,
            account: 'acct-limited',
            windows: [{ ...window, usedPercent: 100 }],
            usageLimitedUntilMs: future,
          },
          { ...quota[0]!, account: 'acct-paused', windows: [{ ...window, usedPercent: 10 }] },
        ],
      });
    }
    const names = () => screen.getAllByTestId('provider-account-row').map((row) => rowName(row));

    it('counts accounts by status in the toolbar and sorts the ones that need action to the top', async () => {
      fleet();
      expect(screen.getByTestId('provider-count')).toHaveTextContent('3 accounts');
      const status = screen.getByLabelText('Status');
      expect((await readOptions(status)).map((o) => o.label)).toEqual([
        'All statuses 3',
        'Normal 1',
        'Needs attention 1',
        'Paused 1',
      ]);
      // Same vendor group, so only the order changes: limited first, then paused, then normal.
      expect(names()).toEqual(['acct-limited', 'acct-paused', 'acct-fine']);
    });

    it('filters the list from the status option and keeps the filter in the URL', async () => {
      const { replaceState } = await import('$app/navigation');
      fleet();
      await chooseValue(screen.getByLabelText('Status'), 'attention');
      expect(vi.mocked(replaceState)).toHaveBeenLastCalledWith('?status=attention', {});
      expect(names()).toEqual(['acct-limited']);
      // The counts keep showing the whole fleet, and "All statuses" clears the filter.
      expect(shownLabel(screen.getByLabelText('Status'))).toBe('Needs attention 1');
      await chooseValue(screen.getByLabelText('Status'), 'all');
      expect(names()).toHaveLength(3);
    });

    it('offers a quiet link to the accounts that need action, and hides it once that filter is on', async () => {
      const { replaceState } = await import('$app/navigation');
      fleet();
      const link = screen.getByTestId('provider-attention-link');
      expect(link).toHaveTextContent('1 need attention');
      await fireEvent.click(link);
      expect(vi.mocked(replaceState)).toHaveBeenLastCalledWith('?status=attention', {});
      expect(names()).toEqual(['acct-limited']);
      expect(screen.queryByTestId('provider-attention-link')).toBeNull();
      await chooseValue(screen.getByLabelText('Status'), 'all');
      expect(screen.getByTestId('provider-attention-link')).toBeInTheDocument();
    });

    it('shows no attention link when nothing needs action', () => {
      renderPage();
      expect(screen.queryByTestId('provider-attention-link')).toBeNull();
    });

    it('puts the subscription strategy in one muted line with a plain sentence', () => {
      fleet();
      const line = screen.getByTestId('strategy-block');
      expect(within(line).getByLabelText('Account usage strategy')).toBeInTheDocument();
      expect(within(line).getByTestId('strategy-description')).toHaveTextContent(
        'Spread new sessions across accounts while keeping sessions sticky.',
      );
    });

    it('cuts a long account name with an ellipsis (full value in the tooltip), never mid-token', () => {
      fleet();
      for (const name of screen.getAllByTestId('provider-account-cell')) {
        const cls = name.firstElementChild!.className;
        expect(cls).toMatch(/(^|\s)truncate/);
        expect(cls).not.toMatch(/break-all|overflow-wrap/);
      }
    });

    it('opens the row menu in the top layer, flips it above a row at the bottom, and returns focus', async () => {
      fleet();
      const rows = screen.getAllByTestId('provider-account-row');
      const lastRow = rows[rows.length - 1]!;
      const trigger = within(lastRow).getByTestId('provider-actions');
      expect(trigger).toHaveAccessibleName('More actions');
      Object.defineProperty(document.documentElement, 'clientHeight', {
        configurable: true,
        value: 768,
      });
      Object.defineProperty(document.documentElement, 'clientWidth', {
        configurable: true,
        value: 1280,
      });
      const box = (left: number, top: number, width: number, height: number) =>
        ({
          x: left,
          y: top,
          left,
          top,
          width,
          height,
          right: left + width,
          bottom: top + height,
          toJSON: () => ({}),
        }) as DOMRect;
      const rect = vi
        .spyOn(Element.prototype, 'getBoundingClientRect')
        .mockImplementation(function (this: Element) {
          if (
            this.getAttribute('role') === 'dialog' &&
            this.getAttribute('aria-label') === 'More actions'
          )
            return box(0, 0, 224, 220);
          // The wrapper around the trigger sits 38px above the bottom edge of the viewport.
          if (this.tagName === 'SPAN' && this.contains(trigger)) return box(1000, 730, 36, 36);
          return box(0, 0, 0, 0);
        });
      try {
        await fireEvent.click(trigger);
        const panel = screen.getByRole('dialog', { name: 'More actions' });
        // Top layer: moved to <body>, so the table frame cannot clip it.
        expect(panel.parentElement).toBe(document.body);
        expect(panel).toHaveAttribute('popover', 'manual');
        await waitFor(() => {
          const top = Number.parseInt(panel.style.top, 10);
          // Below the trigger it would sit at 772 (off the 768px viewport); flipped, it
          // sits above the trigger (< 730).
          expect(top).toBeGreaterThan(0); // positioned, not the initial 0px
          expect(top).toBeLessThan(730);
        });
        expect(within(panel).getByRole('button', { name: 'Manage' })).toBeInTheDocument();

        // Escape closes it and focus goes back to the trigger.
        await fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.queryByRole('dialog', { name: 'More actions' })).not.toBeInTheDocument();
        expect(trigger).toHaveFocus();

        // Choosing an item runs it, closes the menu and returns focus to the trigger.
        await fireEvent.click(trigger);
        await fireEvent.click(
          within(screen.getByRole('dialog', { name: 'More actions' })).getByRole('button', {
            name: 'Manage',
          }),
        );
        expect(screen.queryByRole('dialog', { name: 'More actions' })).not.toBeInTheDocument();
        expect(await screen.findByRole('dialog', { name: /manage account/i })).toBeInTheDocument();
      } finally {
        rect.mockRestore();
      }
    });

    it('gives every quota window a readable width instead of stretching it, at most two per row', () => {
      fleet();
      const grids = screen.getAllByTestId('provider-quota-windows');
      expect(grids.length).toBeGreaterThan(0);
      for (const grid of grids) {
        expect(grid.className).toContain('flex-wrap');
        const windows = Array.from(grid.children).filter((c) => c.tagName === 'DIV');
        expect(windows.length).toBeLessThanOrEqual(2);
        for (const win of windows) expect(win.className).toMatch(/(^|\s)w-44/);
      }
    });

    it('keeps the strategy sentence short and left-aligned, with the long detail one hover away', async () => {
      renderPage({ selectionStrategy: 'use_expiring' });
      const line = screen.getByTestId('strategy-block');
      const sentence = within(line).getByTestId('strategy-description');
      expect(sentence).toHaveTextContent(
        'Favors accounts with more unused quota that resets soon.',
      );
      expect(sentence.className).not.toContain('text-right');
      expect(line.className).not.toContain('items-end');
      await fireEvent.focus(within(line).getByRole('button', { name: 'Details' }));
      expect(await screen.findByRole('tooltip')).toHaveTextContent(
        'New requests are assigned at random by expiring quota.',
      );
    });

    it('lists the quota windows beyond two as a +N in the cell, each one on hover', async () => {
      renderPage({
        quota: [
          {
            ...quota[0]!,
            windows: [
              {
                key: '5h',
                usedPercent: 90,
                resetsAtMs: Date.now() + 3_600_000,
                windowMinutes: 300,
              },
              {
                key: '7d',
                usedPercent: 60,
                resetsAtMs: Date.now() + 86_400_000,
                windowMinutes: 10_080,
              },
              {
                key: '7d-fable',
                usedPercent: 5,
                resetsAtMs: Date.now() + 86_400_000,
                windowMinutes: 10_080,
              },
            ],
          },
        ],
      });
      const cell = within(screen.getByTestId('provider-account-row')).getByTestId(
        'provider-quota-cell',
      );
      expect(within(cell).getByText('5h')).toBeInTheDocument();
      expect(within(cell).queryByText('7d · Fable')).not.toBeInTheDocument();
      const more = within(cell).getByTestId('provider-quota-more');
      expect(more).toHaveTextContent('+1');
      await fireEvent.mouseEnter(more);
      expect(await screen.findByRole('tooltip')).toHaveTextContent('7d · Fable: 5% used');
    });

    it('explains an API key that stopped in plain words and keeps the provider text', async () => {
      const original = vi.mocked(fetch).getMockImplementation()!;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init?: RequestInit) => {
          if (url === '/admin/api/api-key-pools')
            return Response.json({
              pools: [
                {
                  id: 'anthropic-api',
                  type: 'anthropic',
                  configured: true,
                  timezone: 'UTC',
                  strategy: 'round_robin',
                  models: ['m'],
                  accounts: [
                    {
                      id: 'k1',
                      name: 'Team key',
                      mask: '••••1234',
                      enabled: true,
                      priority: 50,
                      models: null,
                      state: 'quota_exhausted',
                      reason: 'quota',
                      reasonMessage: 'Your credit balance is too low to access the Anthropic API.',
                      nextRetryAt: Date.now() + 3_600_000,
                      probeUntil: null,
                      deniedModels: [],
                    },
                  ],
                  usage: [],
                },
              ],
            });
          return original(url, init);
        }),
      );
      renderPage({ providers: [], usage: [], quota: [] });
      const row = await screen.findByTestId('key-provider-row');
      expect(within(row).getByTestId('provider-reason')).toHaveTextContent(
        'The provider account is out of credit. Top it up to continue.',
      );
      expect(row).not.toHaveTextContent('credit balance is too low');
      // Fixed reading order: name, then status · type · provider and key, then the muted
      // line with the reason followed by when it is tried again.
      expect(within(row).getByTestId('provider-reason')).toHaveTextContent(
        /Top it up to continue\. · Next retry .+/,
      );
      const order = ['provider-status-cell', 'provider-type-cell', 'provider-reason'].map((id) =>
        within(row).getByTestId(id),
      );
      expect(order[0]!.compareDocumentPosition(order[1]!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(order[1]!.compareDocumentPosition(order[2]!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(within(row).getByTestId('provider-account-cell')).toHaveTextContent('••••1234');
      // The provider's own words are in the account's editor, one click from the row.
      await fireEvent.click(within(row).getByTestId('provider-account-cell'));
      const editor = await screen.findByRole('dialog', { name: /edit (api )?key account/i });
      expect(within(editor).getByTestId('provider-reason-raw')).toHaveTextContent(
        'Your credit balance is too low to access the Anthropic API.',
      );
    });
  });
});

// Phase E1 (v2 list): the whole row opens the account, a row carries one switch and one ⋯,
// the status counts live in the toolbar, and the allocation strategy is one muted line.
describe('providers list (v2)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setAccountPrivacy(false);
  });
  beforeEach(() => {
    localStorage.clear();
    // The Toolbar measures itself; jsdom has no ResizeObserver.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/admin/api/agy/accounts') return Response.json({ accounts: [] });
        if (url.startsWith('/admin/api/upstream/provider-usage'))
          return Response.json({ configured: false });
        if (url === '/admin/api/api-key-pools') return Response.json({ pools: [] });
        if (url === '/admin/api/providers')
          return Response.json({ configured: true, providers: [] });
        throw new Error(`Unexpected request: ${url}`);
      }),
    );
    getOAuthOverview.mockReset();
    requestOAuthRefresh.mockReset();
    setAccountSchedule.mockReset();
    setAccountSchedule.mockResolvedValue(undefined);
    streamAccountTest.mockReset();
    getAccountModels.mockReset();
    getAccountModels.mockResolvedValue({ available: [], mode: 'automatic', models: [] });
    invalidateAllMock.mockReset();
  });

  function twoAccounts() {
    const base = provider().accounts[0]!;
    renderPage({
      providers: [
        provider({
          accounts: [
            { ...base, account: 'acct-one', priority: 1 },
            { ...base, account: 'acct-two', priority: 2, schedulable: false },
          ],
        }),
      ],
    });
  }

  it('opens the account when any quiet part of the row is clicked, and not when a control is', async () => {
    renderPage();
    const row = screen.getByTestId('provider-account-row');
    const link = within(row).getByRole('link');
    const followed = vi.fn((event: Event) => event.preventDefault());
    link.addEventListener('click', followed);
    await fireEvent.click(within(row).getByTestId('provider-calls-cell'));
    expect(followed).toHaveBeenCalledTimes(1);
    await fireEvent.click(within(row).getByRole('switch', { name: 'Schedulable' }));
    await fireEvent.click(within(row).getByTestId('provider-actions'));
    expect(followed).toHaveBeenCalledTimes(1);
  });

  it('keeps one switch and one ⋯ on a row: no Test, Details or chevron button', () => {
    renderPage();
    const row = screen.getByTestId('provider-account-row');
    expect(within(row).queryByRole('button', { name: 'Test' })).toBeNull();
    expect(within(row).queryByRole('button', { name: 'Details' })).toBeNull();
    expect(within(row).queryByTestId('provider-row-toggle')).toBeNull();
    expect(within(row).getAllByRole('switch')).toHaveLength(1);
    expect(within(row).getAllByRole('button')).toHaveLength(1); // only the ⋯ (a switch is its own role)
  });

  it('puts Test first and Details second in the ⋯ menu, ahead of the existing actions', async () => {
    renderPage();
    const menu = await openMenu(screen.getByTestId('provider-account-row'));
    const items = [...menu.querySelectorAll('.menu-item, .menu-item-danger')].map((item) =>
      item.textContent?.trim(),
    );
    expect(items.slice(0, 3)).toEqual(['Test', 'Details', 'Manage']);
    expect(within(menu).getByRole('link', { name: 'Details' })).toHaveAttribute(
      'href',
      expect.stringContaining('/providers/'),
    );
  });

  it('opens the Test dialog from the ⋯ menu', async () => {
    renderPage();
    const menu = await openMenu(screen.getByTestId('provider-account-row'));
    await fireEvent.click(within(menu).getByRole('button', { name: 'Test' }));
    expect(await screen.findByRole('dialog', { name: /test connection/i })).toBeInTheDocument();
  });

  it('shows the status counts in the toolbar status filter, with no framed summary above it', async () => {
    twoAccounts();
    expect(screen.queryByTestId('provider-summary')).toBeNull();
    const status = screen.getByLabelText('Status');
    expect(shownLabel(status)).toBe('All statuses 2');
    await readOptions(status).then((options) =>
      expect(options.map((o) => o.label)).toEqual([
        'All statuses 2',
        'Normal 1',
        'Needs attention 0',
        'Paused 1',
      ]),
    );
    expect(screen.getByTestId('provider-count')).toHaveTextContent('2 accounts');
  });

  it('filters by the status option and keeps it in the URL', async () => {
    const { replaceState } = await import('$app/navigation');
    twoAccounts();
    await chooseValue(screen.getByLabelText('Status'), 'paused');
    expect(vi.mocked(replaceState)).toHaveBeenLastCalledWith('?status=paused', {});
    expect(screen.getAllByTestId('provider-account-row')).toHaveLength(1);
  });

  it('draws the kind filter as one segmented control inside the single toolbar row', async () => {
    stubOneKeyConnection({ keyless: true });
    renderPage();
    await screen.findAllByTestId('unpooled-provider-row');
    const toolbar = screen.getByTestId('provider-toolbar');
    const kinds = within(toolbar).getByRole('radiogroup', { name: 'Account type' });
    expect(
      within(kinds)
        .getAllByRole('radio')
        .map((r) => r.textContent?.trim()),
    ).toEqual(['All', 'Subscription', 'No key required']);
    expect(within(toolbar).getByLabelText('Search providers')).toBeInTheDocument();
    expect(within(toolbar).getByLabelText('Sort by')).toBeInTheDocument();
  });

  it('shows the allocation strategy as one muted line under the toolbar, with its sentence', async () => {
    renderPage({ selectionStrategy: 'use_expiring' });
    const line = screen.getByTestId('strategy-block');
    expect(within(line).getByLabelText('Account usage strategy')).toBeInTheDocument();
    expect(within(line).getByTestId('strategy-description')).toHaveTextContent(
      'Favors accounts with more unused quota that resets soon.',
    );
    const toolbar = screen.getByTestId('provider-toolbar');
    expect(toolbar.contains(line)).toBe(false);
    expect(toolbar.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.className).not.toMatch(/border|rounded|bg-/);
  });

  it('is a v2 page: one [data-ui=page] root and a framed data table', () => {
    renderPage();
    expect(document.querySelectorAll('[data-ui="page"]')).toHaveLength(1);
    expect(document.querySelector('[data-ui="data-table"]')).not.toBeNull();
  });

  it('has no expand chevron, and the provider raw message moves to the account page / dialogs', () => {
    twoAccounts();
    expect(screen.queryAllByTestId('provider-row-toggle')).toHaveLength(0);
    expect(screen.queryByTestId('provider-row-details')).toBeNull();
  });
});

// A second deployment: no encryption key, no subscription accounts, every connection reads its
// key from the environment. The page shows what works and leaves out what is not set up.
describe('providers list: only what is configured', () => {
  const connection = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    label: `Label ${id}`,
    type: 'openai',
    base_url: `https://${id}.example.test/v1`,
    models: [],
    poolId: id,
    keyless: false,
    managed: false,
    legacyCredentialAvailable: true,
    ...over,
  });
  const emptyPool = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    type: 'openai',
    configured: false,
    timezone: 'UTC',
    strategy: 'round_robin',
    models: [],
    accounts: [],
    usage: [],
    ...over,
  });

  function stubSetup(connections: unknown[], pools: unknown[], encryption = false) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/admin/api/agy/accounts') return Response.json({ accounts: [] });
        if (url.startsWith('/admin/api/upstream/provider-usage'))
          return Response.json({ configured: false });
        if (url === '/admin/api/api-key-pools') return Response.json({ pools });
        if (url === '/admin/api/providers')
          return Response.json({ configured: encryption, providers: connections });
        throw new Error(`Unexpected request: ${url}`);
      }),
    );
  }
  const bare = { configured: false, providers: [], usage: [], quota: [] };

  afterEach(() => {
    vi.unstubAllGlobals();
    setAccountPrivacy(false);
    history.replaceState(null, '', '/admin/providers');
  });
  beforeEach(() => {
    localStorage.clear();
    history.replaceState(null, '', '/admin/providers');
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    getOAuthOverview.mockReset();
    requestOAuthRefresh.mockReset();
    invalidateAllMock.mockReset();
  });

  it('leaves a connection without any key out of the list and its count, and offers it as "Not configured"', async () => {
    const { replaceState } = await import('$app/navigation');
    stubSetup(
      [connection('kimi'), connection('ark', { legacyCredentialAvailable: false })],
      [emptyPool('kimi'), emptyPool('ark')],
    );
    renderPage(bare);
    await screen.findAllByText('Label kimi');
    expect(screen.queryAllByText('Label ark')).toHaveLength(0);
    expect(screen.getByTestId('provider-count')).toHaveTextContent('1 accounts');
    const status = screen.getByLabelText('Status');
    const options = await readOptions(status);
    expect(options.at(-1)).toEqual({ value: 'unset', label: 'Not configured 1', disabled: false });
    expect(options[0]?.label).toBe('All statuses 1');

    await chooseValue(status, 'unset');
    expect(vi.mocked(replaceState)).toHaveBeenLastCalledWith('?status=unset', {});
    const row = await screen.findByTestId('key-provider-row');
    expect(row).toHaveTextContent('Label ark');
    expect(within(row).getByTestId('provider-status-cell')).toHaveTextContent('Not configured');
    expect(screen.queryAllByText('Label kimi')).toHaveLength(0);
  });

  it('falls back to the whole list when nothing is left to set up in the "Not configured" view', async () => {
    history.replaceState(null, '', '/admin/providers?status=unset');
    stubSetup([connection('kimi')], [emptyPool('kimi')]);
    renderPage(bare);
    await screen.findAllByText('Label kimi');
    expect(location.search).toBe('');
    expect(screen.getByTestId('provider-count')).toHaveTextContent('1 accounts');
  });

  it('keeps the "Not configured" view while there is something to set up in it', async () => {
    const { replaceState } = await import('$app/navigation');
    vi.mocked(replaceState).mockClear();
    history.replaceState(null, '', '/admin/providers?status=unset');
    stubSetup(
      [connection('kimi'), connection('ark', { legacyCredentialAvailable: false })],
      [emptyPool('kimi'), emptyPool('ark')],
    );
    renderPage(bare);
    expect(await screen.findAllByText('Label ark')).not.toHaveLength(0);
    expect(screen.queryAllByText('Label kimi')).toHaveLength(0);
    expect(vi.mocked(replaceState)).not.toHaveBeenCalled();
  });

  it('lists the upstream accounts without usage only on request, and keeps that in the address', async () => {
    const { replaceState } = await import('$app/navigation');
    const now = Date.now();
    const upstream = {
      configured: true,
      source: 'https://upstream.example.test',
      snapshot: {
        schemaVersion: 1,
        generatedAt: now,
        providers: [
          {
            id: 'anthropic',
            name: 'Claude upstream',
            accounts: [
              { account: 'busy-member', healthy: true, schedulable: true },
              { account: 'quiet-member', healthy: true, schedulable: true },
            ],
          },
        ],
        usage: [
          {
            providerId: 'anthropic',
            account: 'busy-member',
            requests: 3,
            tokens: 900,
            costUsd: 0.5,
            rpm: 0,
          },
        ],
        quota: [],
        apiKeyPools: [],
      },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/admin/api/agy/accounts') return Response.json({ accounts: [] });
        if (url.startsWith('/admin/api/upstream/provider-usage')) return Response.json(upstream);
        if (url === '/admin/api/api-key-pools') return Response.json({ pools: [] });
        if (url === '/admin/api/providers')
          return Response.json({ configured: false, providers: [] });
        throw new Error(`Unexpected request: ${url}`);
      }),
    );
    renderPage(bare);
    await screen.findByText('busy-member');
    expect(screen.queryByText('quiet-member')).toBeNull();
    await fireEvent.click(
      screen.getByRole('button', { name: '1 more accounts have no usage today' }),
    );
    expect(vi.mocked(replaceState)).toHaveBeenLastCalledWith('?upstream=all', {});
    expect(await screen.findByText('quiet-member')).toBeInTheDocument();
  });

  it('groups a connection under its own vendor, not under the protocol it speaks', async () => {
    stubSetup(
      [connection('kimi'), connection('kimi-cn'), connection('minimax')],
      [emptyPool('kimi'), emptyPool('kimi-cn'), emptyPool('minimax')],
    );
    renderPage(bare);
    await screen.findAllByText('Label kimi');
    const groups = screen.getAllByTestId('provider-family-name').map((n) => n.textContent?.trim());
    expect(groups).toHaveLength(2);
    expect(groups[0]).toMatch(/Kimi · 2 accounts$/);
    expect(groups[1]).toMatch(/Label minimax · 1 accounts$/); // not under "OpenAI"
  });

  it('draws no vendor header when every vendor holds a single account', async () => {
    stubSetup(
      [connection('kimi'), connection('minimax')],
      [emptyPool('kimi'), emptyPool('minimax')],
    );
    renderPage(bare);
    await screen.findAllByText('Label kimi');
    expect(screen.queryAllByTestId('provider-family-name')).toHaveLength(0);
  });

  it('lists Key 7 before Key 10', async () => {
    stubSetup(
      [connection('kimi', { label: 'Key 10' }), connection('kimi-b', { label: 'Key 7' })],
      [emptyPool('kimi'), emptyPool('kimi-b')],
    );
    renderPage(bare);
    await screen.findAllByText('Key 7');
    const text = screen.getAllByTestId('key-provider-row').map((row) => row.textContent ?? '');
    expect(text[0]).toContain('Key 7');
    expect(text[1]).toContain('Key 10');
  });

  it('offers no "Not configured" option when every connection has a key', async () => {
    stubSetup(
      [connection('kimi'), connection('deepseek')],
      [emptyPool('kimi'), emptyPool('deepseek')],
    );
    renderPage(bare);
    await screen.findAllByText('Label kimi');
    expect(screen.queryByLabelText('Status')).toBeNull(); // one possible value: no control
  });

  it('shows a connection whose key is in the environment as a normal, working row', async () => {
    stubSetup([connection('kimi')], [emptyPool('kimi')]);
    renderPage(bare);
    const row = await screen.findByTestId('key-provider-row');
    expect(within(row).getByTestId('provider-status-cell')).toHaveTextContent('Normal');
    expect(within(row).getByTestId('provider-type-cell')).toHaveTextContent(
      'API Key · Environment variable',
    );
    expect(within(row).queryByText('No saved keys')).toBeNull();
    // The row offers no call to action; the menu offers nothing that cannot work.
    expect(within(row).queryByRole('button', { name: 'Add API keys' })).toBeNull();
    const menu = await openMenu(row);
    expect(within(menu).queryByRole('button', { name: 'Add API keys' })).toBeNull();
    expect(menu.querySelectorAll('button[disabled], [aria-disabled="true"]')).toHaveLength(0);
    expect(within(menu).getByRole('button', { name: /^Configure/ })).toBeInTheDocument();
  });

  it('keeps "Add API keys" where it can work: in the row of a connection with no key, once keys can be stored', async () => {
    history.replaceState(null, '', '/admin/providers?status=unset');
    stubSetup(
      [connection('ark', { legacyCredentialAvailable: false })],
      [emptyPool('ark', { configured: true })],
      true,
    );
    renderPage({ ...bare, configured: true });
    const row = await screen.findByTestId('key-provider-row');
    await fireEvent.click(within(row).getByRole('button', { name: 'Add API keys' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });

  it('draws no button or menu item that can never be pressed', async () => {
    history.replaceState(null, '', '/admin/providers?status=unset');
    stubSetup([connection('ark', { legacyCredentialAvailable: false })], [emptyPool('ark')]);
    renderPage(bare);
    const row = await screen.findByTestId('key-provider-row');
    expect(within(row).queryByRole('button', { name: 'Add API keys' })).toBeNull();
    expect(row.querySelectorAll('button[disabled]')).toHaveLength(0);
    const menu = await openMenu(row);
    expect(menu.querySelectorAll('button[disabled], [aria-disabled="true"]')).toHaveLength(0);
    expect(within(menu).queryByRole('button', { name: 'Add API keys' })).toBeNull();
  });

  it('shows the encryption-key warning only when subscription accounts exist; the add flow says why OAuth is off', async () => {
    stubSetup([connection('kimi')], [emptyPool('kimi')]);
    const page = renderPage(bare);
    await screen.findAllByText('Label kimi');
    expect(screen.queryByText(/OAuth login is disabled/i)).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Add provider' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add provider' });
    expect(within(dialog).getByRole('button', { name: 'OAuth login' })).toBeDisabled();
    expect(within(dialog).getByText(/Set HELM_OAUTH_ENC_KEY/)).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'API key' })).toBeEnabled();
    page.unmount();

    stubSetup([], []);
    renderPage({ ...bare, providers: [provider()], usage, quota });
    expect(await screen.findByText(/OAuth login is disabled/i)).toBeInTheDocument();
  });

  it('keeps the add flow open to OAuth login when encryption is configured', async () => {
    stubSetup([], [], true);
    renderPage({ ...bare, configured: true });
    await fireEvent.click(screen.getByRole('button', { name: 'Add provider' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add provider' });
    expect(within(dialog).getByRole('button', { name: 'OAuth login' })).toBeEnabled();
    expect(within(dialog).queryByText(/Set HELM_OAUTH_ENC_KEY/)).toBeNull();
  });

  it('shows the kind tabs only for kinds that exist, and none when there is one kind', async () => {
    stubSetup([connection('kimi')], [emptyPool('kimi')]);
    const only = renderPage(bare);
    await screen.findAllByText('Label kimi');
    expect(screen.queryByRole('radiogroup', { name: 'Account type' })).toBeNull();
    only.unmount();

    stubSetup([connection('kimi')], [emptyPool('kimi')]);
    renderPage({ ...bare, configured: true, providers: [provider()], usage, quota });
    await screen.findAllByText('Label kimi');
    const kinds = screen.getByRole('radiogroup', { name: 'Account type' });
    expect(
      within(kinds)
        .getAllByRole('radio')
        .map((r) => r.textContent?.trim()),
    ).toEqual(['All', 'Subscription', 'API Key']);
  });

  it('shows no sort control when there is nothing to order', async () => {
    stubSetup([connection('kimi')], [emptyPool('kimi')]);
    renderPage(bare);
    await screen.findAllByText('Label kimi');
    expect(screen.queryByLabelText('Sort by')).toBeNull();
  });

  it('hides a column that has no value in any listed row', async () => {
    stubSetup(
      [connection('kimi'), connection('deepseek')],
      [emptyPool('kimi'), emptyPool('deepseek')],
    );
    renderPage(bare);
    await screen.findAllByText('Label kimi');
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent?.trim())).toEqual([
      'Account',
      'More actions',
    ]);
  });

  it('shows the usage, quota, priority and enabled columns once a row has something to put in them', async () => {
    stubSetup([], []);
    renderPage({ ...bare, configured: true, providers: [provider()], usage, quota });
    await screen.findByTestId('provider-account-row');
    expect(
      screen.getAllByRole('columnheader').map((h) => h.textContent?.replace(/[↑↓]/g, '').trim()),
    ).toEqual(['Account', 'Usage', 'Quota and balance', 'Priority', 'Enabled', 'More actions']);
  });

  it('shows the provider refresh line only when there are subscription accounts', async () => {
    const refreshed = { ...idleRefresh, state: 'succeeded' as const, lastSuccessAt: Date.now() };
    stubSetup([connection('kimi')], [emptyPool('kimi')]);
    const none = renderPage({ ...bare, refresh: refreshed });
    await screen.findAllByText('Label kimi');
    expect(screen.queryByTestId('provider-refresh-status')).toBeNull();
    none.unmount();

    stubSetup([], []);
    renderPage({
      ...bare,
      configured: true,
      providers: [provider()],
      usage,
      quota,
      refresh: refreshed,
    });
    expect(await screen.findByTestId('provider-refresh-status')).toBeInTheDocument();
  });
});
