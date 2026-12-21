// Small URL helpers shared by the primitives whose state lives in a query param
// (`Tabs` → `?tab=`, `SectionNav` → `?section=`). Pure, so they are unit-tested.

/** The query string (no leading `?`) with `param` set to `value`, or removed when `null`. */
export function withSearchParam(search: string, param: string, value: string | null): string {
  const params = new URLSearchParams(search);
  if (value === null) params.delete(param);
  else params.set(param, value);
  return params.toString();
}

/** `pathname` plus the new query string; no trailing `?` when the query is empty. */
export function hrefWithParam(
  pathname: string,
  search: string,
  param: string,
  value: string | null,
): string {
  const query = withSearchParam(search, param, value);
  return query ? `${pathname}?${query}` : pathname;
}
