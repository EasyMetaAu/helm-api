// Pure model of the admin shell: the grouped navigation, active-item matching, the
// remembered sidebar state and the header breadcrumbs. Kept free of Svelte so the rules
// are unit-tested; the layout only renders what this returns.
import { displayAccount } from './account-privacy';
import { safeBackTo } from './nav';

export type NavItem = { seg: string; label: string; desc: string; icon: string };
/** `label: null` is the ungrouped top entry (Overview). */
export type NavGroup = { label: string | null; items: NavItem[] };

// Single-path outline icons (Heroicons style) — no icon dependency, stays lean.
// `desc` is a plain-words one-liner shown as the tooltip so a non-expert operator can
// tell the screens apart at a glance. Labels and descs are English i18n keys, translated
// at render time; they need a static anchor in lib/i18n/extraction-anchors.svelte.
const OVERVIEW: NavItem = {
  seg: '',
  label: 'Overview',
  desc: 'Traffic and health at a glance',
  icon: 'm2.25 12 8.954-8.955c.44-.439 1.152-.439 1.591 0L21.75 12M4.5 9.75v10.5a.75.75 0 0 0 .75.75h4.5a.75.75 0 0 0 .75-.75V15a.75.75 0 0 1 .75-.75h2.25a.75.75 0 0 1 .75.75v5.25c0 .415.336.75.75.75h4.5a.75.75 0 0 0 .75-.75V9.75',
};

export const NAV_GROUPS: NavGroup[] = [
  { label: null, items: [OVERVIEW] },
  {
    label: 'Connect',
    items: [
      {
        seg: 'providers',
        label: 'Providers',
        desc: 'Connect AI subscriptions',
        // A plug: the supply side of the gateway (the padlock read as "security").
        icon: 'M9 3v4m6-4v4M7 7h10v4a5 5 0 0 1-10 0V7Zm5 9v5',
      },
      {
        seg: 'keys',
        label: 'API Keys',
        desc: 'Client keys and their lane limits',
        icon: 'M15.75 5.25a3 3 0 0 1 3 3m3 0a6 6 0 0 1-7.029 5.912c-.563-.097-1.159.026-1.563.43L10.5 17.25H8.25v2.25H6v2.25H2.25v-2.818c0-.597.237-1.17.659-1.591l6.499-6.499c.404-.404.527-1 .43-1.563A6 6 0 1 1 21.75 8.25Z',
      },
    ],
  },
  {
    label: 'Routing',
    items: [
      {
        seg: 'lanes',
        label: 'Lanes',
        desc: 'Quality tiers and fallback models',
        icon: 'M6 12 3.269 3.125A59.769 59.769 0 0 1 21.485 12 59.768 59.768 0 0 1 3.27 20.875L5.999 12Zm0 0h7.5',
      },
      {
        seg: 'policies',
        label: 'Routing rules',
        desc: 'Rules that override or cap the lane',
        icon: 'M9 12.75 11.25 15 15 9.75m-3-7.036A11.959 11.959 0 0 1 3.598 6 11.99 11.99 0 0 0 3 9.749c0 5.592 3.824 10.29 9 11.623 5.176-1.332 9-6.03 9-11.622 0-1.31-.21-2.571-.598-3.751h-.152c-3.196 0-6.1-1.248-8.25-3.285Z',
      },
      {
        seg: 'classifier',
        label: 'Classification',
        desc: 'How a request is matched to a lane',
        icon: 'M3.792 2.938A49.069 49.069 0 0 1 12 2.25c2.797 0 5.54.236 8.209.688a1.857 1.857 0 0 1 1.541 1.836v1.044a3 3 0 0 1-.879 2.121l-6.182 6.182a1.5 1.5 0 0 0-.439 1.061v2.927a3 3 0 0 1-1.658 2.684l-1.757.878A.75.75 0 0 1 9.75 21v-5.818a1.5 1.5 0 0 0-.44-1.06L3.13 7.938a3 3 0 0 1-.879-2.121V4.774c0-.897.64-1.683 1.542-1.836Z',
      },
    ],
  },
  {
    label: 'Operate',
    items: [
      {
        seg: 'requests',
        label: 'Requests',
        desc: 'Every request and the lane it took',
        icon: 'M3.75 12h16.5m-16.5 5.25h16.5M3.75 6.75h16.5',
      },
      {
        seg: 'memory',
        label: 'Memory',
        desc: 'Facts and reflections the gateway remembers',
        icon: 'M12 6.042A8.967 8.967 0 0 0 6 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 0 1 6 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 0 1 6-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0 0 18 18a8.967 8.967 0 0 0-6 2.292m0-14.25v14.25',
      },
    ],
  },
  {
    label: 'System',
    items: [
      {
        seg: 'settings',
        label: 'Settings',
        desc: 'System Settings',
        icon: 'M9.594 3.94c.09-.542.56-.94 1.11-.94h2.593c.55 0 1.02.398 1.11.94l.213 1.281c.063.374.313.686.645.87.074.04.147.083.22.127.325.196.72.257 1.075.124l1.217-.456a1.125 1.125 0 0 1 1.37.49l1.296 2.247a1.125 1.125 0 0 1-.26 1.431l-1.003.827c-.293.241-.438.613-.43.992a7.723 7.723 0 0 1 0 .255c-.008.378.137.75.43.991l1.004.827c.424.35.534.955.26 1.43l-1.298 2.247a1.125 1.125 0 0 1-1.369.491l-1.217-.456c-.355-.133-.75-.072-1.076.124a6.47 6.47 0 0 1-.22.128c-.331.183-.581.495-.644.869l-.213 1.281c-.09.543-.56.94-1.11.94h-2.594c-.55 0-1.019-.398-1.11-.94l-.213-1.281c-.062-.374-.312-.686-.644-.87a6.52 6.52 0 0 1-.22-.127c-.325-.196-.72-.257-1.076-.124l-1.217.456a1.125 1.125 0 0 1-1.369-.49l-1.297-2.247a1.125 1.125 0 0 1 .26-1.431l1.004-.827c.292-.24.437-.613.43-.991a6.932 6.932 0 0 1 0-.255c.007-.38-.138-.751-.43-.992l-1.004-.827a1.125 1.125 0 0 1-.26-1.43l1.297-2.247a1.125 1.125 0 0 1 1.37-.491l1.216.456c.356.133.751.072 1.076-.124.072-.044.146-.086.22-.128.332-.183.582-.495.644-.869l.214-1.28Z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
      },
    ],
  },
];

export const NAV_ITEMS: NavItem[] = NAV_GROUPS.flatMap((group) => group.items);

/** The four modules pinned to the phone tab bar; the fifth tab, "More", lists everything. */
export const TAB_BAR_SEGS = ['', 'requests', 'providers', 'keys'] as const;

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
export const SIDEBAR_STORAGE_KEY = 'helm_admin_sidebar';
const EXPANDED_FROM_PX = 1280;

export function defaultSidebarCollapsed(viewportWidth: number): boolean {
  return viewportWidth < EXPANDED_FROM_PX;
}

export function resolveSidebarCollapsed(saved: boolean | null, viewportWidth: number): boolean {
  return saved ?? defaultSidebarCollapsed(viewportWidth);
}

export function readSidebarPreference(storage: Pick<Storage, 'getItem'>): boolean | null {
  try {
    const value = storage.getItem(SIDEBAR_STORAGE_KEY);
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
): void {
  try {
    storage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? 'collapsed' : 'expanded');
  } catch {
    // The choice just won't survive a reload.
  }
}

// — Breadcrumbs: detail pages only; list pages show nothing on the left of the header. —
export type Crumb = { label: string; href?: string; testid?: string };

export type CrumbInput = {
  routeId: string | null;
  data: Record<string, unknown>;
  base: string;
  privacy: boolean;
  /** Translates an English i18n key. */
  t: (key: string) => string;
  /** Name of the memory space or key whose page is open on /memory (null on the list). */
  memoryRecord?: string | null;
};

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

// The label of a back destination: the module its first path segment belongs to.
function moduleLabel(path: string, base: string, fallback: string): string {
  const rest = path.slice(base.length).replace(/^\/+/, '');
  const seg = rest.split(/[/?#]/)[0] ?? '';
  return NAV_ITEMS.find((item) => item.seg !== '' && item.seg === seg)?.label ?? fallback;
}

export function buildCrumbs({
  routeId,
  data,
  base,
  privacy,
  t,
  memoryRecord = null,
}: CrumbInput): Crumb[] {
  switch (routeId) {
    case '/memory':
      // One page, two levels: the list has no crumb, a memory space or key page is
      // "Memory › name" (the page tells the layout the name while it is open).
      return memoryRecord
        ? [
            { label: t('Memory'), href: `${base}/memory`, testid: 'back-to-memory' },
            { label: memoryRecord },
          ]
        : [];
    case '/requests/[traceId]': {
      // Same destination the old "← back" link had: the exact list/filter state the user
      // came from, carried in ?from= and validated by safeBackTo.
      const backTo = safeBackTo(
        typeof data.backTo === 'string' ? data.backTo : null,
        `${base}/requests`,
      );
      return [
        {
          label: t(moduleLabel(backTo, base, 'Requests')),
          href: backTo,
          testid: 'back-to-requests',
        },
        { label: t('Request details') },
      ];
    }
    case '/keys/[keyId]': {
      const name = record(data.key).name;
      return [
        { label: t('API Keys'), href: `${base}/keys` },
        { label: typeof name === 'string' && name ? name : t('Unnamed') },
      ];
    }
    case '/providers/[accountId]': {
      const providerId = typeof data.providerId === 'string' ? data.providerId : '';
      const account = typeof data.account === 'string' ? data.account : '';
      return [
        { label: t('Providers'), href: `${base}/providers` },
        { label: displayAccount(privacy, providerId, account) },
      ];
    }
    default:
      return [];
  }
}

// — Error pages: what to say, and the way out. Strings are English i18n keys (anchored in
// lib/i18n/extraction-anchors.svelte); the error page translates them. —
export type ErrorCopy = {
  title: string;
  message: string;
  /** The module the failed URL sits in; its entry page is the primary way out. */
  module: { label: string; href: string } | null;
};

const NOT_FOUND_MESSAGES: Record<string, string> = {
  providers: 'We could not find this account. It may have been removed, or the link may be wrong.',
  keys: 'We could not find this API key. It may have been deleted, or the link may be wrong.',
  requests: 'We could not find this request. It may have expired, or the link may be wrong.',
};

export function describeError(input: {
  status: number;
  pathname: string;
  base: string;
}): ErrorCopy {
  const rest = input.pathname.slice(input.base.length).replace(/^\/+/, '');
  const seg = rest.split('/')[0] ?? '';
  const item = NAV_ITEMS.find((candidate) => candidate.seg !== '' && candidate.seg === seg);
  const module = item ? { label: item.label, href: hrefForSeg(input.base, item.seg) } : null;
  if (input.status === 404) {
    return {
      title: 'Page not found',
      message: NOT_FOUND_MESSAGES[seg] ?? 'We could not find this page. The link may be wrong.',
      module,
    };
  }
  return {
    title: 'Something went wrong',
    message: 'This page could not be loaded. Try again in a moment, or go back to the overview.',
    module,
  };
}
