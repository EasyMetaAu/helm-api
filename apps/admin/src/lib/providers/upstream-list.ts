// What the upstream-usage card lists. "Nothing to show" is not shown: an account with no quota and
// no usage is counted in one closing line instead, and a column with no value in any listed row
// is not drawn. Pure functions, so the rules are unit-tested apart from the markup.
import type { StatusGroup } from '../../routes/providers/account-list';

/** The facts the listing rules look at; the card's own row type extends it. */
export interface UpstreamListRow {
  id: string;
  statusGroup: StatusGroup;
  tokens: number;
  requests: number;
  costUsd: number | null | undefined;
  /** How many quota windows (or limits) the row has. */
  windows: number;
}

const hasUsage = (row: UpstreamListRow): boolean =>
  row.tokens > 0 || row.requests > 0 || (row.costUsd ?? 0) > 0;
const hasQuota = (row: UpstreamListRow): boolean => row.windows > 0;

/** An account that needs action (reconnect, limited, invalid key) is always worth a line. */
const isIdle = (row: UpstreamListRow): boolean =>
  row.statusGroup !== 'attention' && !hasUsage(row) && !hasQuota(row);

export function splitIdleRows<T extends UpstreamListRow>(
  rows: T[],
  showAll: boolean,
): { listed: T[]; idle: T[] } {
  const idle = rows.filter(isIdle);
  return { listed: showAll ? rows : rows.filter((row) => !isIdle(row)), idle };
}

export function upstreamColumnsInUse(rows: UpstreamListRow[]): { usage: boolean; quota: boolean } {
  return { usage: rows.some(hasUsage), quota: rows.some(hasQuota) };
}
