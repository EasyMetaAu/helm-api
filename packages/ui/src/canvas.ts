import { writable } from 'svelte/store';

// The grey canvas is the app shell's business (its `<main>` wears it), but only a page knows
// whether it is built from cards. A canvas `Page` registers itself here while it is mounted
// and the shell reads `canvasActive`. A count, not a flag: during a route change the new page
// can mount before the old one is destroyed, and the flag must not flicker off.
const mounted = writable(0);

/** True while at least one canvas `Page` is mounted. The shell binds `<main>` to it. */
export const canvasActive = { subscribe: mounted.subscribe };

/** Called by `Page canvas`; returns the cleanup that unregisters it. */
export function registerCanvasPage(): () => void {
  mounted.update((n) => n + 1);
  return () => mounted.update((n) => Math.max(0, n - 1));
}
