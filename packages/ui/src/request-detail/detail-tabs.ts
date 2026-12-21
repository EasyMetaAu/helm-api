// URL state of the request detail page's content tabs (`?tab=`), shared by admin and
// portal. Wide screens always show the summary and the route next to the tabs, so only the
// content tabs apply there. On a phone the summary and the route become two more tabs
// (`overview`, `route`) so one small screen shows one thing at a time.

export type ContentTab = 'conversation' | 'request' | 'upstream' | 'response' | 'images';
export type PhoneTab = 'overview' | 'route';
export type DetailTab = ContentTab | PhoneTab;

const ORDER: readonly ContentTab[] = ['conversation', 'request', 'upstream', 'response', 'images'];
const ALL: readonly DetailTab[] = ['overview', 'route', ...ORDER];

/** The tabs that have something to show, in their fixed order. */
export function visibleTabs(o: {
  conversation: boolean;
  upstream: boolean;
  images: boolean;
  phone: boolean;
}): DetailTab[] {
  const content = ORDER.filter(
    (tab) =>
      (tab !== 'conversation' || o.conversation) &&
      (tab !== 'upstream' || o.upstream) &&
      (tab !== 'images' || o.images),
  );
  return o.phone ? ['overview', 'route', ...content] : content;
}

/** The tab to show for a raw `?tab=` value; invalid or hidden values fall back to the default. */
export function resolveDetailTab(
  raw: string | null,
  o: { available: readonly ContentTab[]; phone: boolean },
): DetailTab {
  const requested = ALL.find((tab) => tab === raw);
  if (requested) {
    if (requested === 'overview' || requested === 'route') {
      if (o.phone) return requested;
    } else if (o.available.includes(requested)) {
      return requested;
    }
  }
  if (o.phone) return 'overview';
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
