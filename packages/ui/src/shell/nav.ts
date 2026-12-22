// Pure model of the app shell shared by the admin and the portal: what a nav item and a
// group look like, active-item matching, the remembered sidebar state and the breadcrumb
// type. Free of Svelte and of any router, so the rules are unit-tested and both apps feed
// the same shell components from their own nav lists.

/** One module link. `seg` is the first path segment ('' = the overview at the base path). */
export type NavItem = {
  seg: string;
  /** Already translated. */
  label: string;
  /** Already translated plain-words one-liner, shown as the tooltip of the expanded sidebar. */
  desc: string;
  /** One Heroicons-style outline path. */
  icon: string;
};

/** `label: null` is the ungrouped top entry (Overview). `key` is the English source label. */
export type NavGroup = { key: string | null; label: string | null; items: NavItem[] };

export type Crumb = { label: string; href?: string; testid?: string };

export function hrefForSeg(base: string, seg: string): string {
  return seg === '' ? `${base}/` : `${base}/${seg}`;
}

/** A module is active on its entry page and on every page below it. */
export function isNavActive(pathname: string, base: string, seg: string): boolean {
  const current = pathname.replace(/\/+$/, '');
  const root = base.replace(/\/+$/, '');
  if (seg === '') return current === root || current === '';
  const target = `${root}/${seg}`;
  return current === target || current.startsWith(`${target}/`);
}

// — Sidebar: expanded (224px) from 1280px, the 64px icon rail below it; what the user
// chose last wins over that default. —
const EXPANDED_FROM_PX = 1280;
export const DEFAULT_SIDEBAR_STORAGE_KEY = 'helm_sidebar';

export function defaultSidebarCollapsed(viewportWidth: number): boolean {
  return viewportWidth < EXPANDED_FROM_PX;
}

export function resolveSidebarCollapsed(saved: boolean | null, viewportWidth: number): boolean {
  return saved ?? defaultSidebarCollapsed(viewportWidth);
}

export function readSidebarPreference(
  storage: Pick<Storage, 'getItem'>,
  storageKey: string = DEFAULT_SIDEBAR_STORAGE_KEY,
): boolean | null {
  try {
    const value = storage.getItem(storageKey);
    if (value === 'collapsed') return true;
    if (value === 'expanded') return false;
  } catch {
    // Storage blocked (private mode): fall back to the width default.
  }
  return null;
}

export function writeSidebarPreference(
  storage: Pick<Storage, 'setItem'>,
  collapsed: boolean,
  storageKey: string = DEFAULT_SIDEBAR_STORAGE_KEY,
): void {
  try {
    storage.setItem(storageKey, collapsed ? 'collapsed' : 'expanded');
  } catch {
    // The choice just won't survive a reload.
  }
}
