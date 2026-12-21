// Previous / next request arrows on the Portal request detail page: turn the list URL the
// page was opened from (`?from=`) back into the same read-only list query, so the arrows
// walk the list in the order the key holder saw it. The row lookup is the shared
// `findNeighbors` from @helm/ui.
import {
  parseFilters,
  REQUESTS_BATCH_SIZE,
  resolveCustomDayWindow,
  resolveWindow,
} from "./requests-filters";

export interface PortalNeighborQuery {
  query: {
    pageSize: number;
    status?: "ok" | "error";
    model?: string;
    lane?: string;
    decided_by?: "rules" | "eval" | "default" | "fallback";
    session?: string;
    start?: number;
    end?: number;
  };
  startPage: number;
}

export function portalNeighborArgs(
  search: URLSearchParams,
  nowMs: number,
): PortalNeighborQuery {
  const filters = parseFilters(search);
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
      model: filters.model,
      lane: filters.lane,
      decided_by: filters.decidedBy,
      session: filters.session,
      start,
      end,
    },
  };
}
