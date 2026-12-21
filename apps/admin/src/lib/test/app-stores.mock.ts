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
export function setMockPage(next: Partial<MockPage> & { path?: string }): void {
  const { path, ...rest } = next;
  pageStore.set({
    ...initial,
    ...rest,
    url: path ? new URL(`http://localhost${path}`) : (rest.url ?? initial.url),
  });
}
export function resetMockPage(): void {
  pageStore.set(initial);
}
export const navigating = readable(null);
export const updated = readable(false);
