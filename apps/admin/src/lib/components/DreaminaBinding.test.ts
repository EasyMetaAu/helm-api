import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, it, vi, expect } from 'vitest';
import DreaminaBinding from './DreaminaBinding.svelte';
afterEach(() => vi.unstubAllGlobals());
it('shows a server-owned device flow and saves only the selected canvas and limits', async () => {
  let loggedIn = false,
    bound = false;
  const challenge = { url: 'https://jimeng.jianying.com/verify', code: 'ACME123' };
  const post = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: string, o?: RequestInit) => {
      if (path.endsWith('/login')) return Response.json({ loggedIn: false, challenge });
      if (path.endsWith('/choices'))
        return Response.json({
          accountId: '123456',
          canvases: [{ name: 'Studio', projectId: 'project' }],
          images: ['image'],
          videos: ['video'],
        });
      if (path.endsWith('/bind')) {
        post(JSON.parse(String(o?.body)));
        bound = true;
      }
      return Response.json({ enabled: true, configured: true, loggedIn, bound, matches: bound });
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
  await fireEvent.change(screen.getByLabelText('Canvas'), { target: { value: 'project' } });
  await fireEvent.change(screen.getByLabelText('Image model'), { target: { value: 'image' } });
  await fireEvent.click(screen.getByRole('button', { name: 'Bind account' }));
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith({
      accountId: '123456',
      projectId: 'project',
      imageModel: 'image',
      maxCredits: 0,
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
