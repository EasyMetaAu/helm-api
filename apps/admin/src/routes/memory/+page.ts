import { getMemoryStats, listScopes } from '$lib/api/memory.js';
import type { PageLoad } from './$types.js';

// SPA load: fetch only the first memory-scope page plus status. The redacted key
// list stays lazy until the operator opens the Key tab (or a key's page), so this
// route never starts two potentially large reads together.
//
// It deliberately does NOT read the URL: the page owns its own URL state (tab, scope,
// key, search, status). A load that read `url` would re-run on every click that only
// changes `?scope=` or `?q=`.
export const load: PageLoad = async () => {
  const [scopePage, initialStats] = await Promise.all([
    listScopes({ limit: 50, offset: 0 }),
    getMemoryStats(),
  ]);
  return { scopePage, initialStats };
};
