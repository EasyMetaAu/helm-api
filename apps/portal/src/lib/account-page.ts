// "My key" page, the read-only twin of the admin's key detail page. Pure helpers: the page
// section and the usage window live in the URL; the access, content and memory facts are
// words, not raw settings. Unit-tested in account-page.test.ts.
import { CLIENT_LABELS } from "@helm/shared";
import type { Me } from "./api/portal";
import { enumLabel } from "./format/enum-labels";
import {
  DEFAULT_RANGE,
  RANGE_KEYS,
  isValidDateParam,
  resolveCustomDayWindow,
  resolveWindow,
  type RangeKey,
} from "./requests-filters";

export type Tr = (
  key: string,
  vars?: Record<string, string | number>,
) => string;

// The page is one column; these are its anchors, in page order. `overview` is the top and
// stays out of the URL.
export const ACCOUNT_SECTIONS = [
  "overview",
  "usage",
  "memory",
  "requests",
] as const;
export type AccountSection = (typeof ACCOUNT_SECTIONS)[number];

export interface AccountQuery {
  range: RangeKey;
  startDate?: string;
  endDate?: string;
  section: AccountSection;
}

export function parseAccountQuery(sp: URLSearchParams): AccountQuery {
  const rangeRaw = sp.get("range") ?? "";
  const start = sp.get("start")?.trim();
  const end = sp.get("end")?.trim();
  return {
    range: (RANGE_KEYS as readonly string[]).includes(rangeRaw)
      ? (rangeRaw as RangeKey)
      : DEFAULT_RANGE,
    startDate: isValidDateParam(start) ? start : undefined,
    endDate: isValidDateParam(end) ? end : undefined,
    section:
      ACCOUNT_SECTIONS.find((section) => section === sp.get("section")) ??
      "overview",
  };
}

function hasCustomRange(q: AccountQuery): boolean {
  return Boolean(
    q.startDate && q.endDate && resolveCustomDayWindow(q.startDate, q.endDate),
  );
}

/** The query string for a view: defaults left out, a valid custom range replacing the preset. */
export function accountSearch(q: AccountQuery): string {
  const qs = new URLSearchParams();
  if (q.section !== "overview") qs.set("section", q.section);
  if (hasCustomRange(q)) {
    qs.set("start", q.startDate as string);
    qs.set("end", q.endDate as string);
  } else if (q.range !== DEFAULT_RANGE) {
    qs.set("range", q.range);
  }
  return qs.toString();
}

/** The window of the Usage and Requests sections, always with concrete bounds. */
export function accountWindow(
  q: AccountQuery,
  nowMs: number,
): { start: number; end: number } {
  if (q.startDate && q.endDate) {
    const custom = resolveCustomDayWindow(q.startDate, q.endDate);
    if (custom) return custom;
  }
  if (q.range === "all") return { start: 0, end: nowMs };
  const win = resolveWindow(q.range, nowMs);
  return { start: win.start ?? 0, end: win.end ?? nowMs };
}

const FOLLOWS_DEFAULT = "Follows the system default (no limit)";

export interface AccessRow {
  id:
    | "role"
    | "lanes"
    | "models"
    | "fastMode"
    | "clients"
    | "rateLimit"
    | "concurrency";
  label: string;
  value: string;
}

/** Every access setting of the key, one row each; a setting left open says so. */
export function accessRows(
  me: Pick<
    Me,
    | "role"
    | "allowed_lanes"
    | "allow_custom_model"
    | "allow_fast_mode"
    | "client_policy"
    | "rate_limit"
    | "concurrency_limit"
  >,
  tr: Tr,
  formatNumber: (n: number) => string,
): AccessRow[] {
  const rpm = me.rate_limit?.rpm;
  return [
    { id: "role", label: tr("Role"), value: tr(enumLabel("role", me.role)) },
    {
      id: "lanes",
      label: tr("Allowed lanes"),
      value:
        me.allowed_lanes == null
          ? tr("All lanes")
          : me.allowed_lanes.length === 0
            ? tr("None")
            : me.allowed_lanes.join(", "),
    },
    {
      id: "models",
      label: tr("Models"),
      value: me.allow_custom_model
        ? tr("Can use any model directly")
        : tr("Only through lanes"),
    },
    {
      id: "fastMode",
      label: tr("Fast mode"),
      value: me.allow_fast_mode ? tr("Yes") : tr("No"),
    },
    {
      id: "clients",
      label: tr("Allowed clients"),
      value:
        me.client_policy == null
          ? tr("All clients")
          : me.client_policy.allowed_clients.length === 0
            ? tr("No clients allowed. Contact your administrator.")
            : me.client_policy.allowed_clients
                .map((id) => CLIENT_LABELS[id])
                .join(", "),
    },
    {
      id: "rateLimit",
      label: tr("Rate limit"),
      value: rpm == null ? tr(FOLLOWS_DEFAULT) : `${rpm} RPM`,
    },
    {
      id: "concurrency",
      label: tr("Concurrency limit"),
      value:
        me.concurrency_limit == null
          ? tr(FOLLOWS_DEFAULT)
          : formatNumber(me.concurrency_limit),
    },
  ];
}

export function memoryModeText(mode: Me["memory"]["mode"], tr: Tr): string {
  return mode === "inject"
    ? tr("Records and brings it into chats")
    : mode === "observe"
      ? tr("Records only")
      : tr("Not turned on");
}

/** What is stored of each request, and for how long. */
export function contentText(content: Me["request_content"], tr: Tr): string {
  const what =
    content.mode === "session"
      ? tr("Session transcripts")
      : content.mode === "payload"
        ? tr("Full requests and responses")
        : tr("Metadata only");
  return content.mode !== "none" && content.retention_days != null
    ? `${what} · ${tr("Kept {days} days", { days: content.retention_days })}`
    : what;
}
