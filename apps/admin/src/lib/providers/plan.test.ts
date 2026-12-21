import { describe, expect, it } from 'vitest';
import { subscriptionPlan } from './plan';

describe('subscriptionPlan', () => {
  it('names the Claude plan from the account', () => {
    expect(subscriptionPlan('anthropic', { anthropicPlanType: 'max' }, undefined)).toBe('Max');
    expect(subscriptionPlan('anthropic', { anthropicPlanType: null }, undefined)).toBeNull();
  });

  it('names the Codex plan from the quota snapshot first, then from the token claim', () => {
    expect(
      subscriptionPlan('openai-codex', { chatgptPlanType: 'plus' }, { planType: 'pro_lite' }),
    ).toBe('Pro Lite');
    expect(subscriptionPlan('openai-codex', { chatgptPlanType: 'plus' }, undefined)).toBe('Plus');
  });

  it('has no plan for other providers', () => {
    expect(subscriptionPlan('kimi', { chatgptPlanType: 'plus' }, undefined)).toBeNull();
  });
});
