import { describe, expect, it } from 'vitest';
import type { ApiKeyView } from '$lib/api/keys.js';
import {
  budgetParts,
  hasRestrictions,
  limitSummary,
  memoryText,
  restrictionTags,
} from './key-caps.js';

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
    ).toEqual(['Memory: Record and use']);
    expect(labels(key({ memory_mode: 'observe' }))).toEqual(['Memory: Record only']);
  });

  it('says in words how a key uses memory: the mode, how conversations are told apart, the project', () => {
    expect(
      memoryText(
        key({
          memory_mode: 'inject',
          memory_thread_source: 'auto',
          memory_project_id: 'agentcrew',
        }),
        tr,
      ),
    ).toBe('Record and use · Conversations detected automatically · Project agentcrew');
    expect(memoryText(key({ memory_mode: 'observe', memory_thread_source: 'header' }), tr)).toBe(
      'Record only · Conversations from the x-thread-id header',
    );
    expect(memoryText(key({ memory_mode: 'off' }), tr)).toBeNull();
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

describe('limitSummary', () => {
  const ids = (k: ApiKeyView, defaults = null as Parameters<typeof limitSummary>[1]) =>
    limitSummary(k, defaults, tr).rows.map((row) => row.id);

  it('collapses a key with no limits into one sentence instead of five "unlimited" rows', () => {
    const summary = limitSummary(key(), null, tr);
    expect(summary.rows).toEqual([]);
    expect(summary.sentence).toBe('All limits follow the system default (unlimited).');
  });

  it('keeps a limit that follows an unlimited system default in the sentence', () => {
    const off = { enabled: false, rpm: 120, tpm: 5000 };
    const unlimited = { enabled: true, rpm: 0, tpm: 0 };
    expect(limitSummary(key(), off, tr).rows).toEqual([]);
    expect(limitSummary(key(), unlimited, tr).rows).toEqual([]);
  });

  it('shows a limit that follows a REAL system default, with its number', () => {
    const rows = limitSummary(key(), { enabled: true, rpm: 120, tpm: 0 }, tr).rows;
    expect(rows).toEqual([
      { id: 'rpm', label: 'Requests per minute', value: 'Follows system default (120)' },
    ]);
  });

  it('shows only what the key sets, split into requests and tokens per minute', () => {
    const summary = limitSummary(
      key({ rate_limit_rpm: 60, rate_limit_tpm: 2_000_000, concurrency_limit: 4 }),
      null,
      tr,
    );
    expect(summary.rows).toEqual([
      { id: 'rpm', label: 'Requests per minute', value: '60' },
      { id: 'tpm', label: 'Tokens per minute', value: '2M' },
      { id: 'concurrency', label: 'Concurrency', value: '4' },
    ]);
    expect(summary.sentence).toBe('The other limits follow the system default (unlimited).');
  });

  it('shows a key that explicitly lifts a system limit as unlimited', () => {
    const rows = limitSummary(
      key({ rate_limit_rpm: 0 }),
      { enabled: true, rpm: 120, tpm: 0 },
      tr,
    ).rows;
    expect(rows).toEqual([{ id: 'rpm', label: 'Requests per minute', value: 'Unlimited' }]);
  });

  it('lists the thinking cap and the budget when set, and has no sentence when all five show', () => {
    expect(ids(key({ max_reasoning_effort: 'high' }))).toEqual(['effort']);
    const all = limitSummary(
      key({
        rate_limit_rpm: 60,
        rate_limit_tpm: 100,
        concurrency_limit: 2,
        max_reasoning_effort: 'medium',
        budget_spend_usd: 5,
        budget_window_seconds: 86_400,
      }),
      null,
      tr,
    );
    expect(all.rows.map((row) => row.id)).toEqual([
      'rpm',
      'tpm',
      'concurrency',
      'effort',
      'budget',
    ]);
    expect(all.rows.find((row) => row.id === 'budget')?.value).toBe('$5.00 · 1d');
    expect(all.sentence).toBeNull();
  });
});
