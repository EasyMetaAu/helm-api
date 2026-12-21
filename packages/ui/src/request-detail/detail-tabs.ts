// URL state of the request detail page's content tabs (`?tab=`), shared by admin and
// portal. The page is one column at every width: the route and the details are sections
// above the content, so the tabs only switch between views of the request's content.

export type ContentTab = 'conversation' | 'request' | 'upstream' | 'response' | 'images';
/** Kept as an alias: the content tabs are the only tabs. */
export type DetailTab = ContentTab;

const ORDER: readonly ContentTab[] = ['conversation', 'request', 'upstream', 'response', 'images'];

/** The tabs that have something to show, in their fixed order. */
export function visibleTabs(o: {
  conversation: boolean;
  upstream: boolean;
  images: boolean;
}): ContentTab[] {
  return ORDER.filter(
    (tab) =>
      (tab !== 'conversation' || o.conversation) &&
      (tab !== 'upstream' || o.upstream) &&
      (tab !== 'images' || o.images),
  );
}

/**
 * The tab to show for a raw `?tab=` value; an unknown or hidden value (including the old
 * phone-only `overview` / `route`) falls back to the default.
 */
export function resolveDetailTab(
  raw: string | null,
  o: { available: readonly ContentTab[] },
): ContentTab {
  const requested = ORDER.find((tab) => tab === raw);
  if (requested && o.available.includes(requested)) return requested;
  if (o.available.includes('conversation')) return 'conversation';
  if (o.available.includes('request')) return 'request';
  return o.available[0] ?? 'request';
}

/** The query string (with leading `?`) for `search` with `tab` set. */
export function tabSearch(search: string, tab: DetailTab): string {
  const params = new URLSearchParams(search);
  params.set('tab', tab);
  return `?${params.toString()}`;
}
