// Previous / next request arrows on the request detail page. The page remembers the list
// it was opened from (`?from=`); this turns that list's URL back into the same read-only
// query (same filters, same date window; the batches the list loads while scrolling), so the arrows walk the list in
// the order the user saw it. The row lookup itself is the shared `findNeighbors`.
import type { FromTarget } from '@helm/ui';
import { type RequestsQueryParams } from '$lib/api/requests.js';
import { parseKeyDetailFilters, resolveKeyDetailWindow } from '$lib/key-detail-filters.js';
import {
  parseFilters,
  REQUESTS_BATCH_SIZE,
  resolveCustomDayWindow,
  resolveWindow,
} from '$lib/requests-filters.js';

// The key detail page lists 25 requests per page (routes/keys/[keyId]/+page.ts).
const KEY_DETAIL_PAGE_SIZE = 25;

export interface NeighborQuery {
  /** Every filter of the originating list, without the page number. */
  query: Omit<RequestsQueryParams, 'page'>;
  startPage: number;
}

export function neighborRequestArgs(target: FromTarget, nowMs: number): NeighborQuery {
  if (target.kind === 'key') {
    const filters = parseKeyDetailFilters(target.search);
    const { start, end } = resolveKeyDetailWindow(filters, nowMs);
    return {
      startPage: filters.page,
      query: { keyId: target.keyId, pageSize: KEY_DETAIL_PAGE_SIZE, start, end },
    };
  }
  const filters = parseFilters(target.search);
  const custom =
    filters.startDate && filters.endDate
      ? resolveCustomDayWindow(filters.startDate, filters.endDate)
      : null;
  const { start, end } = custom ?? resolveWindow(filters.range, nowMs);
  return {
    // The list scrolls in batches and has no page in its URL (an old `page` / `pageSize` is
    // ignored), so the row is looked for from the first batch down.
    startPage: 1,
    query: {
      pageSize: REQUESTS_BATCH_SIZE,
      status: filters.status,
      decidedBy: filters.decidedBy,
      lane: filters.lane,
      model: filters.model,
      keyId: filters.keyId,
      sessionRef: filters.sessionRef,
      start,
      end,
    },
  };
}
