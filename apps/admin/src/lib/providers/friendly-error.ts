// Plain-words reasons for the raw error text an upstream provider sends back. The raw
// text stays available (tooltip / expanded area); this only decides the short line shown
// under an account that needs attention. Returns the English source string, which is also
// the i18n key — callers pass it through `$t`, and every string is listed in
// `lib/i18n/extraction-anchors.svelte` so i18n:sync keeps it.

const OUT_OF_CREDIT = 'The provider account is out of credit. Top it up to continue.';
const RATE_LIMITED = 'The provider is limiting requests for now. It recovers by itself.';
const REJECTED = 'The provider rejected this key or login. Replace the key or sign in again.';
const UNREACHABLE = 'Helm could not reach the provider. It will try again.';

export const FRIENDLY_UPSTREAM_ERRORS = [OUT_OF_CREDIT, RATE_LIMITED, REJECTED, UNREACHABLE];

// Order matters: a billing message often also says "quota" or "limit", so credit comes
// before rate limit, and a rejected login before the generic network wording.
const RULES: Array<[RegExp, string]> = [
  [
    /credit balance|insufficient[_ ](?:quota|funds|balance)|exceeded your current quota|billing|payment required|out of credit|\b402\b/i,
    OUT_OF_CREDIT,
  ],
  [/rate[_ -]?limit|too many requests|\b429\b|overloaded/i, RATE_LIMITED],
  [
    /unauthorized|invalid[_ ](?:x-)?api[_ -]?key|invalid[_ ]token|authentication|\b40[13]\b|permission denied|token.{0,20}expired|expired.{0,20}token|revoked/i,
    REJECTED,
  ],
  [
    /timed? ?out|timeout|econn(?:reset|refused)|enotfound|fetch failed|network|socket hang up|\b50[234]\b|service unavailable|bad gateway/i,
    UNREACHABLE,
  ],
];

export function friendlyUpstreamError(raw: string | null | undefined): string | null {
  const text = raw?.trim();
  if (!text) return null;
  for (const [pattern, message] of RULES) if (pattern.test(text)) return message;
  return null;
}
