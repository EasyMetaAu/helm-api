import { describe, expect, it } from 'vitest';
import type { ApiKeyView } from '$lib/api/keys.js';
import { budgetParts, hasRestrictions, rateLimitText, restrictionTags } from './key-caps.js';

// Identity translator: the tests read the English source strings.
const tr = (key: string, vars?: Record<string, string | number | undefined>): string =>
  key.replace(/\{(\w+)\}/g, (_, name: string) => String(vars?.[name] ?? ''));

function key(overrides: Partial<ApiKeyView> = {}): ApiKeyView {
  return {
    key_id: 'k1',
    prefix: 'helm_live_k1',
    role: 'user',
    name: null,
    allowed_lanes: null,
    allow_custom_model: false,
    blocked_models: null,
    allow_fast_mode: false,
    disabled: false,
    rate_limit_rpm: null,
    rate_limit_tpm: null,
    budget_requests: null,
    budget_tokens: null,
    budget_spend_usd: null,
    budget_window_seconds: null,
    over_budget_behavior: 'degrade',
    degrade_lane: null,
    concurrency_limit: null,
    memory_mode: 'off',
    memory_project_id: null,
    memory_thread_source: 'header',
    request_content_mode: null,
    max_reasoning_effort: null,
    ...overrides,
  };
}

const labels = (k: ApiKeyView) => restrictionTags(k, tr).map((tag) => tag.label);

describe('restrictionTags', () => {
  it('says nothing about an unrestricted key', () => {
    expect(restrictionTags(key(), tr)).toEqual([]);
    expect(hasRestrictions(key())).toBe(false);
  });

  it('names the allowed lanes, and a legacy empty whitelist as none', () => {
    expect(labels(key({ allowed_lanes: ['economy', 'premium'] }))).toEqual([
      'Lanes: economy, premium',
    ]);
    expect(labels(key({ allowed_lanes: [] }))).toEqual(['Lanes: None']);
    expect(hasRestrictions(key({ allowed_lanes: [] }))).toBe(true);
  });

  it('shows only the limits that are set, compacted', () => {
    expect(
      labels(
        key({
          rate_limit_rpm: 60,
          rate_limit_tpm: 2_000_000,
          concurrency_limit: 4,
          max_reasoning_effort: 'high',
        }),
      ),
    ).toEqual(['60 RPM', '2M TPM', '4 concurrent', 'effort ≤ High']);
  });

  it('summarises the budget and explains what happens over it', () => {
    const [tag] = restrictionTags(
      key({ budget_requests: 1000, budget_spend_usd: 5, budget_window_seconds: 86_400 }),
      tr,
    );
    expect(tag?.id).toBe('budget');
    expect(tag?.label).toBe('Budget: 1K req · $5.00 · 1d');
    expect(tag?.title).toBe('Over budget: switch to economy');
    const [reject] = restrictionTags(
      key({ budget_tokens: 5000, over_budget_behavior: 'reject' }),
      tr,
    );
    expect(reject?.title).toBe('Over budget: reject requests');
  });

  it('shows memory only when it is on', () => {
    expect(labels(key({ memory_mode: 'off' }))).toEqual([]);
    expect(
      labels(
        key({ memory_mode: 'inject', memory_thread_source: 'auto', memory_project_id: 'proj-a' }),
      ),
    ).toEqual(['Memory: Inject · auto thread · proj-a']);
  });

  it('marks elevated access: any-model and fast mode, with a plain tooltip', () => {
    const tags = restrictionTags(key({ allow_custom_model: true, allow_fast_mode: true }), tr);
    expect(tags.map((tag) => tag.label)).toEqual(['Can use any model directly', 'Fast mode']);
    expect(tags[0]?.title).toBe(
      'Requests can name any model directly instead of going through a lane.',
    );
    expect(hasRestrictions(key({ allow_custom_model: true }))).toBe(true);
  });
});

describe('budgetParts', () => {
  it('is empty without a cap and appends the weekly cycle', () => {
    expect(budgetParts(key(), tr)).toEqual([]);
    expect(
      budgetParts(key({ budget_requests: 10, budget_weekly_anchor: '2026-01-01' }), tr),
    ).toEqual(['10 req', 'Every 7 days']);
  });
});

describe('permission tags versus real restrictions', () => {
  it('marks direct model access as a quiet permission, not a restriction', () => {
    const tags = restrictionTags(key({ allow_custom_model: true, rate_limit_rpm: 60 }), tr);
    const any = tags.find((tag) => tag.id === 'any-model');
    expect(any?.quiet).toBe(true);
    expect(any?.title).toBeTruthy();
    expect(tags.find((tag) => tag.id === 'rpm')?.quiet).toBeFalsy();
  });
});

describe('rateLimitText', () => {
  it('names the system default instead of a bare "Default"', () => {
    expect(rateLimitText(null, null, null, tr)).toBe(
      'RPM: Follows system default · TPM: Follows system default',
    );
  });

  it('adds the actual default value when the settings are known', () => {
    const defaults = { enabled: true, rpm: 120, tpm: 0 };
    expect(rateLimitText(null, null, defaults, tr)).toBe(
      'RPM: Follows system default (120) · TPM: Follows system default (Unlimited)',
    );
  });

  it('shows an unlimited system default when rate limiting is switched off', () => {
    const defaults = { enabled: false, rpm: 120, tpm: 5000 };
    expect(rateLimitText(null, 30, defaults, tr)).toBe(
      'RPM: Follows system default (Unlimited) · TPM: 30',
    );
  });

  it('shows a key-level value as is, and 0 as unlimited', () => {
    expect(rateLimitText(60, 0, null, tr)).toBe('RPM: 60 · TPM: Unlimited');
  });
});
