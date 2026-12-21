// Test-only stub for SvelteKit's virtual `$app/stores` module (aliased in the
// standalone admin vitest config). Provides a minimal `page` store so layout/
// page components that read `$page.url.pathname` render under jsdom. The store is
// writable through `setMockPage` so shell tests can stand on a detail route.
import { readable, writable } from 'svelte/store';

type MockPage = {
  url: URL;
  route?: { id: string | null };
  data?: Record<string, unknown>;
  status?: number;
  error?: { message: string } | null;
};

const initial: MockPage = { url: new URL('http://localhost/'), route: { id: '/' }, data: {} };
const pageStore = writable<MockPage>(initial);

export const page = { subscribe: pageStore.subscribe };
// Pages read the address bar (`location`), not `$page.url`, wherever shallow routing can leave
// `page.url` stale. A real navigation moves both, so the mock moves both.
function moveAddress(url: URL): void {
  history.replaceState(null, '', url.pathname + url.search);
}
export function setMockPage(next: Partial<MockPage> & { path?: string }): void {
  const { path, ...rest } = next;
  const url = path ? new URL(`http://localhost${path}`) : (rest.url ?? initial.url);
  moveAddress(url);
  pageStore.set({ ...initial, ...rest, url });
}
export function resetMockPage(): void {
  moveAddress(initial.url);
  pageStore.set(initial);
}
/** SvelteKit's shallow `replaceState` / `pushState`: `$page` fires again, `page.url` stays old. */
export function reemitMockPage(): void {
  pageStore.update((current) => ({ ...current }));
}
export const navigating = readable(null);
export const updated = readable(false);
