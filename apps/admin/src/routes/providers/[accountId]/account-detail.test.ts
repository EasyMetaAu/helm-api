import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateAll, pushState, replaceState } from '$app/navigation';
import { resetMockPage, setMockPage } from '$lib/test/app-stores.mock';
import type { OAuthOverview } from '$lib/api/oauth.js';
import type { AccountDetailData } from './+page.js';
import AccountDetailPage from './+page.svelte';

const invalidateAllMock = vi.mocked(invalidateAll);

const data: AccountDetailData = {
  providerId: 'openai-codex',
  account: 'account@example.com',
  periods: {
    current: [
      {
        windowKey: 'primary',
        periodStartMs: Date.UTC(2026, 7, 13, 4, 44, 41),
        periodEndMs: Date.UTC(2026, 7, 18, 14, 0),
        requests: 3_600,
        tokens: 383_000_000,
        costUsd: 369.37,
        usedPercent: 80,
        approximate: false,
        partial: false,
      },
    ],
    periods: [
      {
        windowKey: 'primary',
        periodStartMs: Date.UTC(2026, 7, 13, 3, 32, 4),
        periodEndMs: Date.UTC(2026, 7, 13, 4, 44, 41),
        requests: 0,
        tokens: 0,
        costUsd: null,
        usedPercent: null,
        approximate: false,
        partial: false,
      },
    ],
    daily: [],
    weekly: [],
  },
  quota: {
    providerId: 'openai-codex',
    account: 'account@example.com',
    windows: [
      {
        key: 'primary',
        usedPercent: 80,
        resetsAtMs: Date.UTC(2026, 7, 20, 4, 44, 41),
        windowMinutes: 10_080,
      },
    ],
    capturedAt: Date.UTC(2026, 7, 18, 14, 0),
    source: 'codex',
    usageLimitedUntilMs: null,
  },
};

describe('provider account detail', () => {
  beforeEach(() => {
    invalidateAllMock.mockReset();
    vi.mocked(pushState).mockReset();
    vi.mocked(replaceState).mockReset();
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 7, 18, 14, 0));
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    setMockPage({ path: '/providers/x' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetMockPage();
  });

  it('hides the window switcher when the account has a single reset window', () => {
    render(AccountDetailPage, { data });
    expect(screen.queryByRole('radiogroup', { name: 'Reset window' })).toBeNull();
  });

  it('shows the window switcher when there are several reset windows', () => {
    const second = { ...data.periods.current[0], windowKey: 'secondary' };
    render(AccountDetailPage, {
      data: {
        ...data,
        providerId: 'anthropic',
        periods: { ...data.periods, current: [...data.periods.current, second] },
      },
    });
    const windows = screen.getByRole('radiogroup', { name: 'Reset window' });
    expect(within(windows).getAllByRole('radio')).toHaveLength(2);
  });

  it.each(['primary', 'secondary'])(
    'shows only the weekly Codex window when it is %s',
    async (weeklyKey) => {
      const shortKey = weeklyKey === 'primary' ? 'secondary' : 'primary';
      const now = Date.now();
      const weekly = { ...data.periods.current[0], windowKey: weeklyKey };
      const short = { ...weekly, windowKey: shortKey, tokens: 8_200_000, usedPercent: 100 };
      render(AccountDetailPage, {
        data: {
          ...data,
          periods: {
            ...data.periods,
            current: [short, weekly],
            periods: [
              { ...short, periodStartMs: short.periodStartMs - 5 * 3_600_000, tokens: 5_500_000 },
              { ...data.periods.periods[0], windowKey: weeklyKey },
            ],
            daily: [{ ...weekly, windowKey: 'day', tokens: 42_000 }],
          },
          quota: {
            ...data.quota!,
            windows: [
              {
                key: shortKey,
                windowMinutes: 300,
                resetsAtMs: now + 2 * 3_600_000,
                usedPercent: 100,
              },
              {
                key: weeklyKey,
                windowMinutes: 10_080,
                resetsAtMs: now + 3 * 86_400_000,
                usedPercent: 80,
              },
            ],
          },
        },
      });

      expect(screen.queryByRole('radiogroup', { name: 'Reset window' })).toBeNull();
      expect(screen.getByText('resets in 3d 0h')).toBeInTheDocument();
      const table = screen.getByRole('table');
      expect(within(table).getByText('383M')).toBeInTheDocument();
      expect(within(table).getByText('80%')).toBeInTheDocument();
      expect(within(table).getAllByRole('row')).toHaveLength(3);
      expect(screen.queryByText('8.2M')).toBeNull();
      expect(screen.queryByText('5.5M')).toBeNull();
      expect(screen.queryByText('100%')).toBeNull();

      await fireEvent.click(screen.getByRole('radio', { name: 'Daily' }));
      expect(within(table).getByText('42K')).toBeInTheDocument();
    },
  );

  it('writes a reset countdown the same way as the account list, in the active language', async () => {
    const { setLocale } = await import('$lib/i18n');
    await setLocale('zh-hans');
    try {
      const now = Date.now();
      render(AccountDetailPage, {
        data: {
          ...data,
          quota: {
            ...data.quota!,
            windows: [
              {
                key: 'primary',
                usedPercent: 80,
                resetsAtMs: now + (8 * 60 + 36) * 60_000 + 30_000,
                windowMinutes: 10_080,
              },
            ],
          },
        },
      });
      expect(screen.getByText('8 小时 36 分后重置')).toBeInTheDocument();
    } finally {
      await setLocale('en');
    }
  });

  it('includes the live current period in the period history', () => {
    render(AccountDetailPage, { data });

    const table = screen.getByRole('table');
    expect(within(table).getByText('Current period')).toBeInTheDocument();
    expect(within(table).getByText('383M')).toBeInTheDocument();
    expect(within(table).getByText('3.6K')).toBeInTheDocument();
    expect(within(table).getByText('80%')).toBeInTheDocument();
    expect(within(table).getAllByRole('row')).toHaveLength(3);
  });

  it('can reload the cache-only period aggregate from the shared refresh control', async () => {
    render(AccountDetailPage, { data });

    await fireEvent.click(screen.getByTestId('refresh-now'));

    expect(invalidateAllMock).toHaveBeenCalledOnce();
  });

  describe('one flat page', () => {
    const overview = {
      configured: true,
      selectionStrategy: 'balanced',
      providers: [
        {
          id: 'openai-codex',
          name: 'Codex',
          flow: 'device_code',
          accounts: [
            {
              account: 'account@example.com',
              expiresAt: null,
              updatedAt: 0,
              healthy: true,
              priority: 20,
              schedulable: true,
              fastMode: false,
              autoReset: true,
              proxy: null,
              models: ['gpt-5.5', 'gpt-5.4'],
            },
          ],
        },
      ],
      usage: [],
      quota: [],
      refresh: {
        state: 'idle',
        jobId: null,
        requestedAt: null,
        startedAt: null,
        finishedAt: null,
        lastSuccessAt: null,
        nextAllowedAt: null,
        error: null,
      },
    } as unknown as OAuthOverview;

    const withModels = (models: string[]): OAuthOverview =>
      ({
        ...overview,
        providers: [
          {
            ...overview.providers[0]!,
            accounts: [{ ...overview.providers[0]!.accounts[0]!, models }],
          },
        ],
      }) as unknown as OAuthOverview;

    it('shows quota, current period, history, models and settings together, with no tabs', () => {
      render(AccountDetailPage, { data: { ...data, overview } });
      expect(screen.queryAllByRole('tab')).toHaveLength(0);
      expect(screen.getByTestId('account-overview')).toBeInTheDocument();
      expect(screen.getByTestId('account-current-period')).toBeInTheDocument();
      expect(screen.getByTestId('account-history')).toBeInTheDocument();
      expect(screen.getByTestId('account-models')).toBeInTheDocument();
      expect(screen.getByTestId('account-settings-summary')).toBeInTheDocument();
      expect(
        screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent?.trim()),
      ).toEqual(
        expect.arrayContaining([
          'Quota and balance',
          'Current period',
          'Models',
          'Account settings',
        ]),
      );
    });

    it('draws the quota as flat rows, with the percent left and the reset next to the bar', () => {
      render(AccountDetailPage, { data: { ...data, overview } });
      const row = within(screen.getByTestId('account-quota-windows')).getByTestId(
        'account-quota-row',
      );
      expect(within(row).getByText('Weekly')).toBeInTheDocument();
      expect(within(row).getByText('20% left')).toBeInTheDocument();
    });

    it('shows the three numbers of the period and the trend in the same section', () => {
      render(AccountDetailPage, { data: { ...data, overview } });
      const stats = within(screen.getByTestId('account-period-stats'));
      expect(stats.getByText('Requests')).toBeInTheDocument();
      expect(stats.getByText('3.6K')).toBeInTheDocument();
      expect(stats.getByText('383M')).toBeInTheDocument();
      expect(stats.getByText('$369.37')).toBeInTheDocument();
      const trend = screen.getByTestId('account-trend');
      expect(within(trend).getAllByTestId('account-trend-bar')).toHaveLength(2);
    });

    it('opens on the top of the page when the address has no section, and does not scroll', () => {
      render(AccountDetailPage, { data: { ...data, overview } });
      expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
      expect(screen.getByTestId('account-tab-overview')).toHaveAttribute(
        'aria-current',
        'location',
      );
    });

    it.each(['usage', 'models', 'settings'])(
      'an old ?tab=%s link scrolls to that section and is rewritten to ?section=',
      (section) => {
        setMockPage({ path: `/providers/x?source=&tab=${section}` });
        render(AccountDetailPage, { data: { ...data, overview } });
        expect(screen.getByTestId(`account-tab-${section}`)).toHaveAttribute(
          'aria-current',
          'location',
        );
        expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
        expect(vi.mocked(replaceState)).toHaveBeenCalledWith(`?source=&section=${section}`, {});
      },
    );

    it('a ?section= link needs no rewrite', () => {
      setMockPage({ path: '/providers/x?section=models' });
      render(AccountDetailPage, { data: { ...data, overview } });
      expect(screen.getByTestId('account-tab-models')).toHaveAttribute('aria-current', 'location');
      expect(vi.mocked(replaceState)).not.toHaveBeenCalled();
    });

    it('choosing a section in the bar pushes ?section= and keeps other parameters', async () => {
      setMockPage({ path: '/providers/x?source=upstream' });
      render(AccountDetailPage, { data: { ...data, overview: null } });
      await fireEvent.click(screen.getByTestId('account-tab-usage'));
      expect(vi.mocked(pushState)).toHaveBeenLastCalledWith('?source=upstream&section=usage', {});
    });

    it('Back after a section click goes to the section before it, even though page.url never moved', async () => {
      setMockPage({ path: '/providers/x?source=upstream' });
      render(AccountDetailPage, { data: { ...data, overview: null } });
      await fireEvent.click(screen.getByTestId('account-tab-usage'));
      expect(screen.getByTestId('account-tab-usage')).toHaveAttribute('aria-current', 'location');
      // Back: the address is the one the page was opened on; `page.url` still says the same.
      setMockPage({ path: '/providers/x?source=upstream' });
      await waitFor(() =>
        expect(screen.getByTestId('account-tab-overview')).toHaveAttribute(
          'aria-current',
          'location',
        ),
      );
    });

    it('lists every model inline when there are 20 or fewer', () => {
      render(AccountDetailPage, {
        data: { ...data, overview: withModels(Array.from({ length: 20 }, (_, i) => `m-${i + 1}`)) },
      });
      const models = screen.getByTestId('account-models');
      expect(within(models).getAllByRole('listitem')).toHaveLength(20);
      // The count names its unit, right after the title.
      expect(within(models).getByRole('heading', { name: 'Models' }).parentElement).toHaveTextContent(
        'Models · 20 models',
      );
      expect(within(models).queryByRole('button', { name: /Show the other/ })).toBeNull();
      expect(within(models).getByRole('button', { name: 'Edit models' })).toBeInTheDocument();
    });

    it('shows the first 16 of a long model list and reveals the rest on request', async () => {
      render(AccountDetailPage, {
        data: { ...data, overview: withModels(Array.from({ length: 30 }, (_, i) => `m-${i + 1}`)) },
      });
      const models = screen.getByTestId('account-models');
      expect(within(models).getAllByRole('listitem')).toHaveLength(16);
      await fireEvent.click(within(models).getByRole('button', { name: 'Show the other 14' }));
      expect(within(models).getAllByRole('listitem')).toHaveLength(30);
      expect(within(models).queryByRole('button', { name: /Show the other/ })).toBeNull();
    });

    it('summarises the account settings as facts and opens the editor on request', async () => {
      render(AccountDetailPage, { data: { ...data, overview } });
      const facts = screen.getByTestId('account-settings-summary');
      expect(within(facts).getByText('Codex')).toBeInTheDocument();
      expect(within(facts).getByText('20')).toBeInTheDocument();
      expect(within(facts).getByText('Auto-reset')).toBeInTheDocument();
      expect(screen.queryByTestId('account-settings')).toBeNull();

      await fireEvent.click(screen.getByRole('button', { name: 'Edit settings' }));
      const settings = screen.getByTestId('account-settings');
      expect(within(settings).getByRole('spinbutton', { name: 'Priority' })).toHaveValue(20);
      expect(within(settings).getByRole('switch', { name: 'Auto-reset' })).toBeChecked();
      expect(within(settings).getByRole('button', { name: 'Proxy' })).toBeInTheDocument();
      expect(screen.queryByTestId('account-settings-summary')).toBeNull();

      await fireEvent.click(screen.getByRole('button', { name: 'Done' }));
      expect(screen.getByTestId('account-settings-summary')).toBeInTheDocument();
    });

    // The list no longer edits these inline: the account page is where they are saved.
    describe('saving the settings', () => {
      const calls: Array<{ url: string; body: unknown }> = [];
      beforeEach(() => {
        calls.length = 0;
        vi.stubGlobal(
          'fetch',
          vi.fn(async (url: string, init?: RequestInit) => {
            calls.push({ url, body: JSON.parse(String(init?.body ?? 'null')) });
            return new Response(null, { status: 204 });
          }),
        );
      });
      afterEach(() => vi.unstubAllGlobals());

      async function openEditor() {
        render(AccountDetailPage, { data: { ...data, overview } });
        await fireEvent.click(screen.getByRole('button', { name: 'Edit settings' }));
        return screen.getByTestId('account-settings');
      }

      it('saves a non-negative integer priority and reloads the page data', async () => {
        const settings = await openEditor();
        await fireEvent.change(within(settings).getByRole('spinbutton', { name: 'Priority' }), {
          target: { value: '3' },
        });
        await waitFor(() =>
          expect(calls).toEqual([
            {
              url: '/admin/api/oauth/openai-codex/account',
              body: { account: 'account@example.com', priority: 3 },
            },
          ]),
        );
        expect(invalidateAllMock).toHaveBeenCalledTimes(1);
      });

      it('rejects an invalid priority without calling the gateway', async () => {
        const settings = await openEditor();
        await fireEvent.change(within(settings).getByRole('spinbutton', { name: 'Priority' }), {
          target: { value: '-1' },
        });
        expect(screen.getByRole('alert')).toHaveTextContent(
          'Priority must be a non-negative integer',
        );
        expect(calls).toHaveLength(0);
      });

      it('turns Auto-reset off through the scheduling endpoint', async () => {
        const settings = await openEditor();
        await fireEvent.click(within(settings).getByRole('switch', { name: 'Auto-reset' }));
        await waitFor(() =>
          expect(calls).toEqual([
            {
              url: '/admin/api/oauth/openai-codex/account',
              body: { account: 'account@example.com', autoReset: false },
            },
          ]),
        );
      });
    });

    it('a link to the settings section opens the editor straight away', () => {
      setMockPage({ path: '/providers/x?section=settings' });
      render(AccountDetailPage, { data: { ...data, overview } });
      expect(screen.getByTestId('account-settings')).toBeInTheDocument();
    });

    it('says in one muted line who provides the account and how it is set up', () => {
      render(AccountDetailPage, { data: { ...data, overview } });
      expect(screen.getByTestId('account-summary').textContent).toMatch(
        /^Codex · Direct · Priority 20 · Updated /,
      );
    });

    it('shows status and the same actions as the row', () => {
      render(AccountDetailPage, { data: { ...data, overview } });
      expect(screen.getByTestId('account-status')).toHaveTextContent('Normal');
      expect(screen.getByRole('switch', { name: 'Schedulable' })).toBeChecked();
      const actions = screen.getByTestId('page-header-actions');
      expect(within(actions).getByRole('button', { name: 'Test' })).toBeInTheDocument();
      expect(within(actions).getAllByRole('button', { name: 'Manage' }).length).toBeGreaterThan(0);
      expect(within(actions).getByTestId('provider-actions')).toBeInTheDocument();
      expect(
        within(screen.getByTestId('account-sections'))
          .getAllByRole('link')
          .map((link) => link.textContent?.trim()),
      ).toEqual(['Overview', 'Usage', 'Models', 'Settings']);
    });

    it('is read-only without a local account row: only quota and usage', () => {
      render(AccountDetailPage, { data: { ...data, overview: null } });
      expect(
        within(screen.getByTestId('account-sections'))
          .getAllByRole('link')
          .map((link) => link.textContent?.trim()),
      ).toEqual(['Overview', 'Usage']);
      expect(screen.queryByTestId('account-models')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Manage' })).not.toBeInTheDocument();
    });
  });
});
