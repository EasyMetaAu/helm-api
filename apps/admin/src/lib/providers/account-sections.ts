// URL state of the account page's sections (`?section=`). The page is one flat column;
// the sections are anchors, not tabs. An account Helm manages has all four; a remote
// (upstream) account is read-only, so it only shows the quota and the usage.
//
// Links written before the page became flat use `?tab=` with the same four names, so an
// old link still lands on the right section.

export type AccountSection = 'overview' | 'usage' | 'models' | 'settings';

export function accountSectionIds(manageable: boolean): AccountSection[] {
  return manageable ? ['overview', 'usage', 'models', 'settings'] : ['overview', 'usage'];
}

/**
 * The section for the address bar: `?section=`, else an old `?tab=`. A missing, unknown or
 * hidden value gives the overview.
 */
export function resolveAccountSection(
  params: URLSearchParams,
  available: readonly AccountSection[],
): AccountSection {
  const wanted = params.get('section') ?? params.get('tab');
  return available.find((section) => section === wanted) ?? 'overview';
}

/** The query string (with leading `?`) for `search` with `section` set and any old `tab` removed. */
export function accountSectionSearch(search: string, section: AccountSection): string {
  const params = new URLSearchParams(search);
  params.delete('tab');
  params.set('section', section);
  return `?${params.toString()}`;
}
