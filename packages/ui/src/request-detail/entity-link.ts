// One "where did this go" entry of a request's detail page (key, upstream account, lane,
// routing rule, session). The page lists them first in its details, as plain links.
export interface EntityLink {
  label: string;
  text: string;
  /** The page that owns the entity; absent for a deleted key or an unlinked value. */
  href?: string;
  title?: string;
  testid?: string;
}
