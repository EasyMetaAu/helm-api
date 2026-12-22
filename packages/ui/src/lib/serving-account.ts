// OpenAI's organization billing benefit can make it reject a request as "Codex BYOK". The
// gateway records the raw provider error; this reads the one code that says so.
export function isCodexCreditPromoRestriction(
  detail: { provider_raw?: unknown } | null | undefined,
): boolean {
  const raw = detail?.provider_raw;
  if (raw === null || typeof raw !== 'object') return false;
  const error = (raw as Record<string, unknown>).error;
  return (
    error !== null &&
    typeof error === 'object' &&
    (error as Record<string, unknown>).code === 'codex_byok_restricted_by_api_credit_promo'
  );
}
