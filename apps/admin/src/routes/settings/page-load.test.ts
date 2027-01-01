import { expect, it, vi } from 'vitest';
import { load } from './+page.js';
it('uses the page fetch for both reads and still renders if the lane list is unavailable', async () => {
  const request = vi.fn(async (url: string) =>
    url === '/admin/api/settings'
      ? Response.json({ default_lane: 'balanced' })
      : new Response(null, { status: 503 }),
  );
  const data = await load({ fetch: request } as unknown as Parameters<typeof load>[0]);
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    '/admin/api/settings',
    '/admin/api/lanes',
  ]);
  expect(data).toMatchObject({ settings: { default_lane: 'balanced' }, lanes: [] });
});
