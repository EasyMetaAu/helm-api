import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getMemoryStats: vi.fn(),
  listScopes: vi.fn(),
  listKeys: vi.fn(),
}));

vi.mock('$lib/api/memory.js', () => ({
  getMemoryStats: (...args: unknown[]) => mocks.getMemoryStats(...args),
  listScopes: (...args: unknown[]) => mocks.listScopes(...args),
}));
vi.mock('$lib/api/keys.js', () => ({
  listKeys: (...args: unknown[]) => mocks.listKeys(...args),
}));

import { load } from './+page.js';

describe('memory page loader', () => {
  beforeEach(() => {
    mocks.getMemoryStats.mockReset().mockResolvedValue({ generatedAt: 'now' });
    mocks.listScopes.mockReset().mockResolvedValue({ rows: [], total: 0 });
    mocks.listKeys.mockReset().mockResolvedValue([]);
  });

  it('loads only the first scope page and stats, leaving keys lazy', async () => {
    const data = await load({ url: new URL('https://helm.test/memory') } as never);

    expect(mocks.listScopes).toHaveBeenCalledWith({ limit: 50, offset: 0 });
    expect(mocks.getMemoryStats).toHaveBeenCalledWith();
    expect(mocks.listKeys).not.toHaveBeenCalled();
    expect(data).toMatchObject({ scopePage: { rows: [], total: 0 } });
  });

  it('does not read the URL, so a click that only changes ?scope= / ?key= / ?q= never reloads it', async () => {
    // A SvelteKit load re-runs when it reads something from `url` that changed. The page
    // reads its own URL state; the loader stays out of it.
    const url = new Proxy(new URL('https://helm.test/memory?key=k1'), {
      get(target, prop) {
        throw new Error(`load read url.${String(prop)}`);
      },
    });
    const data = await load({ url } as never);
    expect(data).not.toHaveProperty('initialKeyId');
  });
});
