import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateAll, replaceState } from '$app/navigation';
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
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 7, 18, 14, 0));
    // The usage history is the "usage" tab of the account home (?tab=usage).
    setMockPage({ path: '/providers/x?tab=usage' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetMockPage();
  });

  it('hides the window switcher when the account has a single reset window', () => {
    render(AccountDetailPage, { data });
    expect(screen.queryByRole('tablist', { name: 'Reset window' })).toBeNull();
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
    const tabs = screen.getByRole('tablist', { name: 'Reset window' });
    expect(within(tabs).getAllByRole('tab')).toHaveLength(2);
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

      expect(screen.queryByRole('tablist', { name: 'Reset window' })).toBeNull();
      expect(screen.getByText('resets in 3d')).toBeInTheDocument();
      const table = screen.getByRole('table');
      expect(within(table).getByText('383M')).toBeInTheDocument();
      expect(within(table).getByText('80%')).toBeInTheDocument();
      expect(within(table).getAllByRole('row')).toHaveLength(3);
      expect(screen.queryByText('8.2M')).toBeNull();
      expect(screen.queryByText('5.5M')).toBeNull();
      expect(screen.queryByText('100%')).toBeNull();

      await fireEvent.click(screen.getByRole('button', { name: 'Daily' }));
      expect(within(table).getByText('42K')).toBeInTheDocument();
    },
  );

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

  describe('account home', () => {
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

    it('opens on the overview with the quota bars and keeps the usage history one tab away', async () => {
      setMockPage({ path: '/providers/x' });
      render(AccountDetailPage, { data: { ...data, overview } });
      expect(screen.getByTestId('account-overview')).toBeInTheDocument();
      expect(screen.getByText('20% left')).toBeInTheDocument();
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
      await fireEvent.click(screen.getByRole('tab', { name: 'Usage' }));
      expect(vi.mocked(replaceState)).toHaveBeenLastCalledWith('?tab=usage', {});
      expect(screen.getByRole('table')).toBeInTheDocument();
    });

    it('shows status and the same actions as the row, and the models and settings tabs', async () => {
      render(AccountDetailPage, { data: { ...data, overview } });
      expect(screen.getByTestId('account-status')).toHaveTextContent('Normal');
      expect(screen.getByRole('switch', { name: 'Schedulable' })).toBeChecked();
      const actions = screen.getByTestId('page-header-actions');
      expect(within(actions).getByRole('button', { name: 'Test' })).toBeInTheDocument();
      expect(within(actions).getAllByRole('button', { name: 'Manage' }).length).toBeGreaterThan(0);
      expect(within(actions).getByTestId('provider-actions')).toBeInTheDocument();
      expect(screen.getAllByRole('tab').map((tab) => tab.textContent?.trim())).toEqual([
        'Overview',
        'Usage',
        'Models',
        'Settings',
      ]);
    });

    it('lists the models and the labelled settings in their tabs', async () => {
      setMockPage({ path: '/providers/x?tab=models' });
      const view = render(AccountDetailPage, { data: { ...data, overview } });
      const models = screen.getByTestId('account-models');
      expect(within(models).getByText('gpt-5.5')).toBeInTheDocument();
      expect(within(models).getByText('gpt-5.4')).toBeInTheDocument();
      view.unmount();
      setMockPage({ path: '/providers/x?tab=settings' });
      render(AccountDetailPage, { data: { ...data, overview } });
      const settings = screen.getByTestId('account-settings');
      expect(within(settings).getByRole('spinbutton', { name: 'Priority' })).toHaveValue(20);
      expect(within(settings).getByRole('switch', { name: 'Auto-reset' })).toBeChecked();
      expect(within(settings).getByRole('button', { name: 'Proxy' })).toBeInTheDocument();
    });

    it('is read-only without a local account row: only overview and usage', () => {
      render(AccountDetailPage, { data: { ...data, overview: null } });
      expect(screen.getAllByRole('tab').map((tab) => tab.textContent?.trim())).toEqual([
        'Overview',
        'Usage',
      ]);
      expect(screen.queryByRole('button', { name: 'Manage' })).not.toBeInTheDocument();
    });
  });
});
