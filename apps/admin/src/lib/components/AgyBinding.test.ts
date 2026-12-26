import { render, screen, fireEvent, within } from '@testing-library/svelte';
import { afterEach, it, expect, vi } from 'vitest';
import AgyBinding from './AgyBinding.svelte';
import { setAccountPrivacy } from '$lib/account-privacy';

afterEach(() => {
  vi.unstubAllGlobals();
  setAccountPrivacy(false);
});

function slot(remaining: number) {
  return {
    signedIn: true,
    email: 'sample@example.org',
    capturedAt: 1798257600000,
    windows: [
      { id: 'a', group: 'Gemini Models', window: '5h', remaining, reset: null },
      {
        id: 'b',
        group: 'Gemini Models',
        window: 'weekly',
        remaining: 100,
        reset: '2026-12-30T00:00:00Z',
      },
      { id: 'c', group: 'Claude and GPT models', window: '5h', remaining: 0, reset: null },
      { id: 'd', group: 'Claude and GPT models', window: 'weekly', remaining: 22, reset: null },
    ],
  };
}

it('shows all accounts and windows inline and refreshes only the chosen slot', async () => {
  const fetcher = vi.fn(async (url: string) =>
    Response.json(
      url.endsWith('accounts')
        ? { accounts: ['one', 'two', 'three'] }
        : url.includes('/one/')
          ? slot(url.endsWith('refresh') ? 60 : 99.84)
          : url.includes('/two/')
            ? slot(5)
            : { signedIn: false },
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  render(AgyBinding);
  const first = within(await screen.findByRole('region', { name: 'one' }));
  const second = within(screen.getByRole('region', { name: 'two' }));
  expect(await first.findByText('0.16% used')).toBeInTheDocument();
  expect(first.getByText(/Remaining 99.84%/)).toBeInTheDocument();
  expect(first.getByRole('progressbar', { name: 'Gemini Models · 5h' })).toHaveAttribute(
    'aria-valuenow',
    '0.16',
  );
  expect(first.getAllByRole('progressbar')).toHaveLength(4);
  expect(first.getByText('0% used')).toBeInTheDocument();
  expect(first.getByText('100% used')).toBeInTheDocument();
  expect(first.getByText(/Resets at/)).toBeInTheDocument();
  expect(first.getByText(/Quota captured at/)).toBeInTheDocument();
  expect(second.getByText('95% used')).toBeInTheDocument();
  expect(screen.getByText('Start sign-in')).toBeInTheDocument();
  await fireEvent.click(first.getByText('Refresh'));
  expect(await first.findByText('40% used')).toBeInTheDocument();
  expect(second.getByText('95% used')).toBeInTheDocument();
  expect(fetcher.mock.calls.filter(([url]) => url.endsWith('refresh')).map(([url]) => url)).toEqual(
    ['/admin/api/agy/one/refresh'],
  );
});

it('keeps account privacy and separates unreadable quota from zero usage', async () => {
  setAccountPrivacy(true);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      Response.json(
        url.endsWith('accounts')
          ? { accounts: ['private-one', 'private-two'] }
          : url.includes('/private-one/')
            ? slot(25)
            : { signedIn: true, email: 'private@example.org', windows: [], quotaUnavailable: true },
      ),
    ),
  );
  render(AgyBinding);
  expect(await screen.findByText('Quota unavailable')).toBeInTheDocument();
  expect(screen.getByText('75% used')).toBeInTheDocument();
  expect(screen.getAllByRole('progressbar')).toHaveLength(4);
  expect(screen.queryByText(/private-|@example/)).toBeNull();
  expect(screen.queryByRole('region', { name: 'private-one' })).toBeNull();
  expect(screen.getAllByText('Sign out')).toHaveLength(2);
});

it('leaves the provider page unchanged when no Agy accounts are configured', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ accounts: [] })),
  );
  const { container } = render(AgyBinding);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  expect(container.querySelector('section')).toBeNull();
});
