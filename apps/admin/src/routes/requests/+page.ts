import { listKeys, type ApiKeyView } from '$lib/api/keys.js';
import { parseFilters } from '$lib/requests-filters.js';
import type { PageLoad } from './$types.js';

// SPA load: read the filter state from the URL and the key choices for the filter bar.
// The rows themselves are NOT loaded here — the list fetches them batch by batch as you
// scroll (see +page.svelte). The list starts over only when the URL filters change.
// Timer ticks update the rows in place without reloading key choices.
// Old `?page=` / `?pageSize=` links are accepted and ignored.
export const load: PageLoad = async ({ url }) => {
  const filters = parseFilters(url.searchParams);
  // Key choices are convenience metadata for the filter bar. If this side fetch
  // hiccups, the request list must still render and the key_id URL filter still
  // works; operators just lose the dropdown labels for that load.
  const keys = await listKeys().catch(() => [] as ApiKeyView[]);
  return { filters, keys };
};
