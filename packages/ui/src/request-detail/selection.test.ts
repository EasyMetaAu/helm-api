import { describe, expect, it } from 'vitest';
import {
  SELECTION_LABELS,
  describeSelection,
  retryBlockedReason,
  selectionLabel,
  selectionRows,
} from './selection.js';

// Echo translator: `{name}` placeholders are filled, everything else passes through, so the
// tests read the English key exactly as a locale lookup would return it for `en`.
const t = (key: string, vars?: Record<string, string | number>): string =>
  key.replace(/\{(\w+)\}/g, (_, name: string) => String(vars?.[name] ?? `{${name}}`));

const candidate = (over: Record<string, unknown>) => ({
  account: 'a@example.com',
  selected: false,
  priority: 10,
  exclusion: null,
  quota_fresh: true,
  quota_pressure: 20,
  expiring_value: null,
  next_reset_ms: null,
  ttft_ms: null,
  tokens_per_second: null,
  ...over,
});

const selection = (over: Record<string, unknown> = {}) => ({
  strategy: 'use_expiring' as const,
  reason: 'sticky_hit' as const,
  captured_at_ms: 0,
  omitted_candidates: 0,
  candidates: [
    candidate({ account: 'one@example.com', exclusion: 'unsupported_model', quota_pressure: 7 }),
    candidate({ account: 'two@example.com', selected: true, quota_pressure: 17, ttft_ms: 2300 }),
    candidate({ account: 'three@example.com', quota_pressure: 29 }),
  ],
  ...over,
});

describe('selection labels', () => {
  it('has a plain-words label for every strategy, reason and exclusion code the gateway records', () => {
    for (const code of ['balanced', 'manual_priority', 'low_risk', 'use_expiring', 'fastest']) {
      expect(SELECTION_LABELS.strategy).toHaveProperty(code);
    }
    for (const code of ['sticky_hit', 'hash_assign', 'lru', 'strategy']) {
      expect(SELECTION_LABELS.reason).toHaveProperty(code);
    }
    for (const code of [
      'disabled',
      'unsupported_model',
      'quota_limit',
      'cooldown',
      'already_tried',
      'identity_pin',
      'capacity',
      'priority',
      'credit_tier',
    ]) {
      expect(SELECTION_LABELS.exclusion).toHaveProperty(code);
    }
  });

  it('never shows a raw snake_case code for a known value', () => {
    for (const group of Object.values(SELECTION_LABELS)) {
      for (const label of Object.values(group)) expect(label).not.toMatch(/_/);
    }
  });

  it('falls back to the raw value for an unknown code instead of going blank', () => {
    expect(selectionLabel('exclusion', 'brand_new_reason')).toBe('brand_new_reason');
    expect(selectionLabel('strategy', 'fastest')).toBe(SELECTION_LABELS.strategy.fastest);
  });
});

describe('describeSelection', () => {
  it('says the reason and the strategy in words, with no raw code', () => {
    const text = describeSelection(selection(), t);
    expect(text).toContain(SELECTION_LABELS.reason.sticky_hit);
    expect(text).toContain(SELECTION_LABELS.strategy.use_expiring);
    expect(text).not.toMatch(/sticky_hit|use_expiring/);
  });

  it('does not repeat the strategy when the strategy itself made the choice', () => {
    const text = describeSelection(selection({ reason: 'strategy', strategy: 'fastest' }), t);
    expect(text).toContain(SELECTION_LABELS.strategy.fastest);
    expect(text.split(SELECTION_LABELS.strategy.fastest)).toHaveLength(2);
  });
});

describe('selectionRows', () => {
  const rows = selectionRows(selection(), { t, accountLabel: (id) => `acct:${id}` });

  it('puts the chosen account first and marks it', () => {
    expect(rows[0]).toMatchObject({ account: 'acct:two@example.com', selected: true, muted: false });
    expect(rows[0]?.result).toBe('Selected');
  });

  it('mutes an account that could not be used and says why in words', () => {
    const excluded = rows.find((r) => r.account === 'acct:one@example.com');
    expect(excluded).toMatchObject({ muted: true, selected: false });
    expect(excluded?.result).toBe(SELECTION_LABELS.exclusion.unsupported_model);
    expect(excluded?.result).not.toMatch(/_/);
  });

  it('calls an eligible account that was not picked "Eligible"', () => {
    const other = rows.find((r) => r.account === 'acct:three@example.com');
    expect(other).toMatchObject({ muted: false, selected: false, result: 'Eligible' });
  });

  it('keeps the quota as a number for the bar, only when it is fresh and known', () => {
    expect(rows[0]?.quota).toBe(17);
    const stale = selectionRows(
      selection({ candidates: [candidate({ quota_fresh: false, quota_pressure: 40 })] }),
      { t, accountLabel: (id) => id },
    );
    expect(stale[0]?.quota).toBeNull();
  });

  it('formats the first-output time, and leaves it empty when unknown', () => {
    expect(rows[0]?.ttft).toBe('2300 ms');
    expect(rows[1]?.ttft).toBeNull();
  });
});

describe('retryBlockedReason', () => {
  it('is null when the original body was saved and exact', () => {
    expect(
      retryBlockedReason({ captured: true, exact: true, parts: { request: true } }),
    ).toBeNull();
  });

  it('says the body was rebuilt from the session when it is not the exact original', () => {
    expect(retryBlockedReason({ captured: true, exact: false, source: 'session' })).toBe(
      'recovered',
    );
  });

  it('says nothing was saved when the metadata is missing or capture was off', () => {
    expect(retryBlockedReason({ captured: false })).toBe('not_saved');
    expect(retryBlockedReason(null)).toBe('not_saved');
    expect(retryBlockedReason({ captured: true, exact: true, parts: { request: false } })).toBe(
      'not_saved',
    );
  });
});
