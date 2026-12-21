// Test-only stub for SvelteKit's virtual `$app/navigation` module (aliased in the
// standalone admin vitest config). The requests list navigates on row click via
// `goto`; tests import this same `goto` (a vi.fn) to assert the target route.
import { vi } from 'vitest';

export const goto = vi.fn();
export const invalidate = vi.fn();
export const invalidateAll = vi.fn();
// Shallow routing writes the address bar at once (and leaves `page.url` alone), so these do too.
const writeAddress = (url: string | URL, _state?: object): void =>
  history.replaceState(null, '', url);
export const replaceState = vi.fn(writeAddress);
export const pushState = vi.fn(writeAddress);
// `afterNavigate` runs its callback once the page is on screen (the first load included). The
// mock runs it at once, so a page that rewrites its address there is testable.
export const afterNavigate = vi.fn((callback: () => void) => callback());

// `beforeNavigate` registers a callback that the real router calls before every
// navigation. The mock keeps the callbacks so a test can play a navigation with
// `fireBeforeNavigate` and check whether the page cancelled it.
type BeforeNavigateCallback = (navigation: {
  type: string;
  willUnload: boolean;
  from: { url: URL } | null;
  to: { url: URL } | null;
  cancel: () => void;
}) => void;
let beforeNavigateCallbacks: BeforeNavigateCallback[] = [];
export const beforeNavigate = vi.fn((callback: BeforeNavigateCallback) => {
  beforeNavigateCallbacks.push(callback);
});
export function resetBeforeNavigate(): void {
  beforeNavigateCallbacks = [];
  beforeNavigate.mockClear();
}
export function fireBeforeNavigate(init: { type?: string; from?: string; to?: string | null }): {
  cancel: ReturnType<typeof vi.fn>;
} {
  const cancel = vi.fn();
  const navigation = {
    type: init.type ?? 'link',
    willUnload: init.to === null,
    from: { url: new URL(init.from ?? 'http://localhost/lanes') },
    to: init.to === null ? null : { url: new URL(init.to ?? 'http://localhost/policies') },
    cancel,
  };
  for (const callback of beforeNavigateCallbacks) callback(navigation);
  return { cancel };
}
