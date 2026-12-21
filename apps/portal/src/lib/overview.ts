// The portal Overview's view state, kept in the URL so a refresh, back/forward and a
// copied link restore the same window and tab. Pure functions only.
import {
  DEFAULT_RANGE,
  RANGE_KEYS,
  isValidDateParam,
  resolveCustomDayWindow,
  type RangeKey,
} from "./requests-filters";

export type OverviewTab = "models" | "daily";

export interface OverviewQuery {
  range: RangeKey;
  startDate?: string;
  endDate?: string;
  tab: OverviewTab;
}

const DAY_MS = 86_400_000;

/** Hour buckets read well for one or two days; daily buckets for anything wider. */
export function overviewBucket(window: {
  range: RangeKey;
  startDate?: string;
  endDate?: string;
}): "hour" | "day" {
  const custom =
    window.startDate && window.endDate
      ? resolveCustomDayWindow(window.startDate, window.endDate)
      : null;
  if (custom) return custom.end - custom.start <= 2 * DAY_MS ? "hour" : "day";
  return window.range === "today" || window.range === "yesterday"
    ? "hour"
    : "day";
}

export function parseOverviewQuery(sp: URLSearchParams): OverviewQuery {
  const rangeRaw = sp.get("range");
  const start = sp.get("start")?.trim();
  const end = sp.get("end")?.trim();
  const range: RangeKey = (RANGE_KEYS as readonly string[]).includes(
    rangeRaw ?? "",
  )
    ? (rangeRaw as RangeKey)
    : DEFAULT_RANGE;
  const startDate = isValidDateParam(start) ? start : undefined;
  const endDate = isValidDateParam(end) ? end : undefined;
  const window = { range, startDate, endDate };
  // The daily table exists only while the series is day-bucketed.
  const tab: OverviewTab =
    sp.get("tab") === "daily" && overviewBucket(window) === "day"
      ? "daily"
      : "models";
  return { ...window, tab };
}

export function overviewSearch(query: OverviewQuery): string {
  const qs = new URLSearchParams();
  const custom =
    query.startDate && query.endDate
      ? resolveCustomDayWindow(query.startDate, query.endDate)
      : null;
  if (custom) {
    qs.set("start", query.startDate as string);
    qs.set("end", query.endDate as string);
  } else if (query.range !== DEFAULT_RANGE) {
    qs.set("range", query.range);
  }
  if (query.tab === "daily") qs.set("tab", "daily");
  return qs.toString();
}
