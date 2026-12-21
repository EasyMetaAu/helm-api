// Previous / next request on the request detail page. Both are read-only lookups against
// the same list the user came from (`?from=` carries its path and filters), so the arrows
// walk the list in the order the user saw it. Nothing is guessed: when the list cannot be
// read or the request is not found in it, the arrows are simply hidden.

export type FromTarget =
  | { kind: 'requests'; search: URLSearchParams }
  | { kind: 'key'; keyId: string; search: URLSearchParams };

/**
 * Classify a `?from=` value. Only a same-app requests list (`<base>/requests`) or, when
 * enabled, a key detail page (`<base>/keys/<id>`) qualifies; everything else (other
 * pages, a request detail, another origin) returns null so no arrows are shown.
 */
export function parseFromTarget(
  from: string | null | undefined,
  opts: { base: string; keys?: boolean },
): FromTarget | null {
  if (!from || !from.startsWith('/') || from[1] === '/' || from[1] === '\\') return null;
  const q = from.indexOf('?');
  const path = q === -1 ? from : from.slice(0, q);
  const search = new URLSearchParams(q === -1 ? '' : from.slice(q + 1));
  if (!path.startsWith(`${opts.base}/`)) return null;
  const rest = path.slice(opts.base.length);
  if (rest === '/requests') return { kind: 'requests', search };
  const key = opts.keys ? /^\/keys\/([^/]+)$/.exec(rest) : null;
  if (key) return { kind: 'key', keyId: decodeURIComponent(key[1] as string), search };
  return null;
}

export interface NeighborPage {
  items: ReadonlyArray<{ request_id: string }>;
  total: number;
  page: number;
  pageSize: number;
}

export interface Neighbors {
  prev: string | null;
  next: string | null;
}

/**
 * Find the rows around `requestId`. Starts at `startPage` and scans up to `maxPages`
 * pages (an infinite-scrolled list has no page in its URL, so the row may be deeper).
 * At a page edge the adjacent page is read for the one missing neighbor; if that read
 * fails only that side stays empty. Returns null when the row is not found.
 */
export async function findNeighbors(
  requestId: string,
  opts: {
    startPage: number;
    maxPages: number;
    fetchPage: (page: number) => Promise<NeighborPage>;
  },
): Promise<Neighbors | null> {
  const { startPage, maxPages, fetchPage } = opts;
  try {
    for (let p = startPage; p < startPage + maxPages; p++) {
      const res = await fetchPage(p);
      const idx = res.items.findIndex((row) => row.request_id === requestId);
      if (idx === -1) {
        if (res.items.length === 0 || p * res.pageSize >= res.total) return null;
        continue;
      }
      let prev: string | null = res.items[idx - 1]?.request_id ?? null;
      let next: string | null = res.items[idx + 1]?.request_id ?? null;
      if (prev === null && p > 1) {
        prev = await edge(() => fetchPage(p - 1), 'last');
      }
      if (next === null && p * res.pageSize < res.total) {
        next = await edge(() => fetchPage(p + 1), 'first');
      }
      return { prev, next };
    }
  } catch {
    return null;
  }
  return null;
}

async function edge(
  read: () => Promise<NeighborPage>,
  which: 'first' | 'last',
): Promise<string | null> {
  try {
    const res = await read();
    const row = which === 'first' ? res.items[0] : res.items[res.items.length - 1];
    return row?.request_id ?? null;
  } catch {
    return null;
  }
}

/** Link to a neighbor's detail page, keeping the originating list and the open tab. */
export function neighborHref(o: {
  base: string;
  requestId: string;
  from: string;
  tab?: string | null;
}): string {
  const tab = o.tab ? `&tab=${encodeURIComponent(o.tab)}` : '';
  return `${o.base}/requests/${encodeURIComponent(o.requestId)}?from=${encodeURIComponent(o.from)}${tab}`;
}
