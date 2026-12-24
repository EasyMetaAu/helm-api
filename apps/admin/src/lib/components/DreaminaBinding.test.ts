import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, it, vi, expect } from 'vitest';
import DreaminaBinding from './DreaminaBinding.svelte';
afterEach(() => vi.unstubAllGlobals());
it('shows a server-owned device flow and binds without loading or choosing any generation settings', async () => {
  let loggedIn = false,
    bound = false;
  const challenge = { url: 'https://jimeng.jianying.com/verify', code: 'ACME123' };
  const post = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, o?: RequestInit) => {
      if (path.endsWith('/login')) return Response.json({ loggedIn: false, challenge });
      if (path.endsWith('/choices')) throw Error('must not load canvas or model lists');
      if (path.endsWith('/bind')) {
        post(JSON.parse(String(o?.body)));
        bound = true;
      }
      return Response.json({
        enabled: true,
        configured: true,
        loggedIn,
        bound,
        matches: bound,
        account: loggedIn ? { accountId: '123456', displayName: 'Studio' } : undefined,
      });
    }),
  );
  render(DreaminaBinding);
  await fireEvent.click(await screen.findByRole('button', { name: /Dreamina/ }));
  await fireEvent.click(await screen.findByRole('button', { name: 'Start sign-in' }));
  expect(await screen.findByText('ACME123')).toBeInTheDocument();
  expect(screen.getByRole('link')).toHaveAttribute('rel', 'noopener noreferrer');
  loggedIn = true;
  await fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(await screen.findByText('Studio')).toBeInTheDocument();
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
  await fireEvent.click(screen.getByRole('button', { name: 'Bind account' }));
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith({
      accountId: '123456',
    }),
  );
  expect(await screen.findByText('Account bound')).toBeInTheDocument();
});
it('hides the control when the optional provider is not installed', async () => {
  const fetch = vi.fn(async () => Response.json({ enabled: false }));
  vi.stubGlobal('fetch', fetch);
  render(DreaminaBinding);
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(screen.queryByRole('button', { name: /Dreamina/ })).not.toBeInTheDocument();
});
