// Pure model of the portal shell: the grouped sidebar / phone tab bar, active matching, the
// breadcrumbs of a request and the error-page copy. Free of Svelte and $app so it is
// unit-tested in the node project. Labels and descriptions are English i18n keys,
// translated at render time (anchored in lib/i18n/extraction-anchors.svelte).
import type { Crumb } from "@helm/ui/shell/nav";
import { hrefForSeg, isNavActive } from "@helm/ui/shell/nav";
import { requestsBackTo } from "./requests-filters";

export type PortalNavItem = {
  seg: string;
  label: string;
  desc: string;
  icon: string;
};
/** `label: null` is the ungrouped top entry (Overview). */
export type PortalNavGroup = { label: string | null; items: PortalNavItem[] };

// Heroicons-style single-path outlines, the same set the admin sidebar uses.
const OVERVIEW: PortalNavItem = {
  seg: "",
  label: "Overview",
  desc: "Your usage and recent requests",
  icon: "m2.25 12 8.954-8.955c.44-.439 1.152-.439 1.591 0L21.75 12M4.5 9.75v10.5a.75.75 0 0 0 .75.75h4.5a.75.75 0 0 0 .75-.75V15a.75.75 0 0 1 .75-.75h2.25a.75.75 0 0 1 .75.75v5.25c0 .415.336.75.75.75h4.5a.75.75 0 0 0 .75-.75V9.75",
};

export const PORTAL_NAV_GROUPS: PortalNavGroup[] = [
  { label: null, items: [OVERVIEW] },
  {
    label: "Use",
    items: [
      {
        seg: "requests",
        label: "Requests",
        desc: "Every request your key made",
        icon: "M3.75 12h16.5m-16.5 5.25h16.5M3.75 6.75h16.5",
      },
      {
        seg: "memory",
        label: "Memory",
        desc: "What Helm remembers for your key",
        icon: "M12 6.042A8.967 8.967 0 0 0 6 3.75c-1.052 0-2.062.18-3 .512v14.25A8.987 8.987 0 0 1 6 18c2.305 0 4.408.867 6 2.292m0-14.25a8.966 8.966 0 0 1 6-2.292c1.052 0 2.062.18 3 .512v14.25A8.987 8.987 0 0 0 18 18a8.967 8.967 0 0 0-6 2.292m0-14.25v14.25",
      },
    ],
  },
  {
    label: "Settings",
    items: [
      {
        seg: "connect",
        label: "Connect a client",
        desc: "Set up Claude Code, Codex or an SDK",
        icon: "M13.19 8.688a4.5 4.5 0 0 1 1.242 7.244l-4.5 4.5a4.5 4.5 0 0 1-6.364-6.364l1.757-1.757m13.35-.622 1.757-1.757a4.5 4.5 0 0 0-6.364-6.364l-4.5 4.5a4.5 4.5 0 0 0 1.242 7.244",
      },
      {
        seg: "account",
        label: "My key",
        desc: "Your key, its access and limits",
        icon: "M15.75 5.25a3 3 0 0 1 3 3m3 0a6 6 0 0 1-7.029 5.912c-.563-.097-1.159.026-1.563.43L10.5 17.25H8.25v2.25H6v2.25H2.25v-2.818c0-.597.237-1.17.659-1.591l6.499-6.499c.404-.404.527-1 .43-1.563A6 6 0 1 1 21.75 8.25Z",
      },
    ],
  },
];

export const PORTAL_NAV: PortalNavItem[] = PORTAL_NAV_GROUPS.flatMap(
  (group) => group.items,
);

/** The four modules pinned to the phone tab bar; the fifth tab, "More", lists everything. */
export const PORTAL_TAB_SEGS = ["", "requests", "memory", "connect"] as const;

export const PORTAL_SIDEBAR_STORAGE_KEY = "helm_portal_sidebar";

export { hrefForSeg };

/** A module is active on its entry page and every page below it; overview only at the root. */
export function isPortalNavActive(
  pathname: string,
  base: string,
  seg: string,
): boolean {
  return isNavActive(pathname, base, seg);
}

export type PortalCrumbInput = {
  routeId: string | null;
  /** The `?from=` of the address: the list the request was opened from. */
  from: string | null;
  base: string;
  /** Translates an English i18n key. */
  t: (key: string) => string;
};

// Detail pages show where they sit in the header; list pages leave it empty. The parent
// crumb is the old "back" link: the exact list/filter state the user came from.
export function buildPortalCrumbs({
  routeId,
  from,
  base,
  t,
}: PortalCrumbInput): Crumb[] {
  if (routeId !== "/requests/[traceId]") return [];
  return [
    {
      label: t("Requests"),
      href: requestsBackTo(from, `${base}/requests`),
      testid: "back-to-requests",
    },
    { label: t("Request details") },
  ];
}

export type ErrorCopy = {
  title: string;
  message: string;
  /** The module the failed URL sits in; its entry page is the primary way out. */
  module: { label: string; href: string } | null;
};

export function describeError(input: {
  status: number;
  pathname: string;
  base: string;
}): ErrorCopy {
  const rest = input.pathname.slice(input.base.length).replace(/^\/+/, "");
  const seg = rest.split("/")[0] ?? "";
  const item = PORTAL_NAV.find((c) => c.seg !== "" && c.seg === seg);
  const module = item
    ? { label: item.label, href: hrefForSeg(input.base, item.seg) }
    : null;
  if (input.status === 404) {
    return {
      title: "Page not found",
      message:
        seg === "requests"
          ? "We could not find this request. It may have expired, or the link may be wrong."
          : "We could not find this page. The link may be wrong.",
      module,
    };
  }
  return {
    title: "Something went wrong",
    message:
      "This page could not be loaded. Try again in a moment, or go back to the overview.",
    module,
  };
}
