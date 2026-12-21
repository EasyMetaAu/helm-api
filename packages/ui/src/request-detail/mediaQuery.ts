import { readable, type Readable } from 'svelte/store';

/** A store that follows a CSS media query (false where `matchMedia` does not exist). */
export function mediaQuery(query: string): Readable<boolean> {
  return readable(false, (set) => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const list = window.matchMedia(query);
    set(list.matches);
    const sync = (event: MediaQueryListEvent) => set(event.matches);
    list.addEventListener('change', sync);
    return () => list.removeEventListener('change', sync);
  });
}
