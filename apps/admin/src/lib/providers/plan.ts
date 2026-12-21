// The subscription plan of an account in words ("Max", "Pro Lite"), for the one-line
// summary under the account title. Claude accounts carry the plan on the account; Codex
// reads it from the latest quota snapshot, then from the token's own claim.
import type { OAuthAccount, OAuthQuotaSnapshot } from '$lib/api/oauth.js';

const CLAUDE_PLANS: Record<string, string> = {
  pro: 'Pro',
  max: 'Max',
  team: 'Team',
  enterprise: 'Enterprise',
};

function words(plan: string): string {
  return plan
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => `${part.slice(0, 1).toUpperCase()}${part.slice(1).toLowerCase()}`)
    .join(' ');
}

export function subscriptionPlan(
  providerId: string,
  account: Pick<OAuthAccount, 'anthropicPlanType' | 'chatgptPlanType'>,
  quota: Pick<OAuthQuotaSnapshot, 'planType'> | undefined,
): string | null {
  if (providerId === 'anthropic') {
    return account.anthropicPlanType ? (CLAUDE_PLANS[account.anthropicPlanType] ?? null) : null;
  }
  if (providerId === 'openai-codex') {
    const plan = quota?.planType ?? account.chatgptPlanType;
    return plan ? words(plan) : null;
  }
  return null;
}
