// The "Permissions and limits" facts of the My key page. A setting that differs from the
// default is a row of its own; the ones left at the default collapse into one sentence
// that names them, so a plain key does not read as six rows of "all" and "no limit" and a
// restricted key looks different at a glance. Pure, so it is unit-tested.
import { CLIENT_LABELS } from "@helm/shared";
import { accountHighlights } from "./account-highlights";
import type { Me } from "./api/portal";

export type Tr = (
  key: string,
  vars?: Record<string, string | number>,
) => string;

type KeySettings = Pick<
  Me,
  | "client_policy"
  | "allowed_lanes"
  | "rate_limit"
  | "concurrency_limit"
  | "allow_custom_model"
  | "allow_fast_mode"
  | "request_content"
>;

export type AccountFactId =
  | "clients"
  | "lanes"
  | "customModel"
  | "fastMode"
  | "rateLimit"
  | "concurrency";

export interface AccountFact {
  id: AccountFactId;
  label: string;
  value: string;
}

export interface AccountFactSummary {
  /** The settings that differ from the default. */
  rows: AccountFact[];
  /** One sentence naming the settings left at the default; null when every one is a row. */
  sentence: string | null;
}

export function accountFacts(
  me: KeySettings,
  tr: Tr,
  formatNumber: (n: number) => string,
): AccountFactSummary {
  const notable = accountHighlights(me);
  const flag = (value: boolean | undefined): string =>
    value === undefined ? tr("Not set") : value ? tr("Yes") : tr("No");
  const rpm = me.rate_limit?.rpm;

  const all: Array<AccountFact & { notable: boolean }> = [
    {
      id: "clients",
      label: tr("Allowed clients"),
      value:
        me.client_policy == null
          ? tr("all")
          : me.client_policy.allowed_clients.length === 0
            ? tr("No clients allowed. Contact your administrator.")
            : me.client_policy.allowed_clients
                .map((id) => CLIENT_LABELS[id])
                .join(", "),
      notable: notable.clients,
    },
    {
      id: "lanes",
      label: tr("Available lanes"),
      value: me.allowed_lanes?.join(", ") ?? tr("all"),
      notable: notable.lanes,
    },
    {
      id: "customModel",
      label: tr("Choose any model"),
      value: flag(me.allow_custom_model),
      notable: notable.customModel,
    },
    {
      id: "fastMode",
      label: tr("Fast mode allowed"),
      value: flag(me.allow_fast_mode),
      notable: notable.fastMode,
    },
    {
      id: "rateLimit",
      label: tr("Rate limit"),
      value: rpm === null || rpm === undefined ? tr("unlimited") : `${rpm} RPM`,
      notable: notable.rateLimit,
    },
    {
      id: "concurrency",
      label: tr("Concurrency limit"),
      value:
        me.concurrency_limit === null
          ? tr("No limit")
          : me.concurrency_limit === undefined
            ? tr("Not set")
            : formatNumber(me.concurrency_limit),
      notable: notable.concurrency,
    },
  ];

  const rows = all
    .filter((fact) => fact.notable)
    .map(({ id, label, value }) => ({ id, label, value }));
  const quiet = all.filter((fact) => !fact.notable).map((fact) => fact.label);
  return {
    rows,
    sentence:
      quiet.length === 0
        ? null
        : tr("At the default: {list}", { list: quiet.join(", ") }),
  };
}
