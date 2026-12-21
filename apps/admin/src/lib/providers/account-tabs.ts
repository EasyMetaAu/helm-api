// URL state of the account home page's tabs (`?tab=`). An account Helm manages has all
// four; a remote (upstream) account is read-only, so it only shows overview and usage.

export type AccountTab = 'overview' | 'usage' | 'models' | 'settings';

export function accountTabIds(manageable: boolean): AccountTab[] {
  return manageable ? ['overview', 'usage', 'models', 'settings'] : ['overview', 'usage'];
}

/** The tab for a raw `?tab=` value; a missing, unknown or hidden value shows the overview. */
export function resolveAccountTab(
  raw: string | null,
  available: readonly AccountTab[],
): AccountTab {
  return available.find((tab) => tab === raw) ?? 'overview';
}

/** The query string (with leading `?`) for `search` with `tab` set. */
export function accountTabSearch(search: string, tab: AccountTab): string {
  const params = new URLSearchParams(search);
  params.set('tab', tab);
  return `?${params.toString()}`;
}
