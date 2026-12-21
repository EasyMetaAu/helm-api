import { describe, expect, it } from 'vitest';
import { candidateStates, selectionColumns } from './trail.js';

describe('candidateStates', () => {
  const attempts = [
    { model: 'a/one', provider: 'a', outcome: 'skipped', skip_reason: 'no_vision_support' },
    { model: 'b/two', provider: 'b', outcome: 'rate_limited' },
    { model: 'c/three', provider: 'c', outcome: 'success' },
  ];

  it('numbers every candidate, in order, and never drops one', () => {
    const rows = candidateStates(['a/one', 'b/two', 'c/three', 'd/four', 'e/five'], attempts);
    expect(rows.map((r) => r.position)).toEqual([1, 2, 3, 4, 5]);
    expect(rows.map((r) => r.name)).toEqual(['a/one', 'b/two', 'c/three', 'd/four', 'e/five']);
  });

  it('marks the one that served, the skipped (with the recorded reason), the failed and the untried', () => {
    const rows = candidateStates(['a/one', 'b/two', 'c/three', 'd/four'], attempts);
    expect(rows.map((r) => r.state)).toEqual(['skipped', 'failed', 'used', 'untried']);
    expect(rows[0]?.reason).toBe('no_vision_support');
    expect(rows[1]?.reason).toBeUndefined();
  });

  it('matches an attempt by provider/model when the candidate is written that way', () => {
    const rows = candidateStates(
      ['openai-codex/gpt-6.3-astra'],
      [{ model: 'gpt-6.3-astra', provider: 'openai-codex', outcome: 'success' }],
    );
    expect(rows[0]?.state).toBe('used');
  });

  it('leaves every candidate untried when nothing matches (lane names, no attempts)', () => {
    const rows = candidateStates(['premium', 'balanced'], []);
    expect(rows.map((r) => r.state)).toEqual(['untried', 'untried']);
  });

  it('keeps a duplicated candidate as two numbered entries', () => {
    const rows = candidateStates(['x', 'x'], []);
    expect(rows.map((r) => r.position)).toEqual([1, 2]);
  });
});

describe('selectionColumns', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    quota_fresh: true,
    quota_pressure: 20,
    ttft_ms: 900,
    ...over,
  });

  it('shows both optional columns when any row has a value', () => {
    expect(selectionColumns([row(), row({ quota_pressure: null, ttft_ms: null })])).toEqual({
      quota: true,
      ttft: true,
    });
  });

  it('hides the first-output column when every row is unknown', () => {
    expect(selectionColumns([row({ ttft_ms: null }), row({ ttft_ms: null })])).toEqual({
      quota: true,
      ttft: false,
    });
  });

  it('hides the quota column when every row is stale or has no pressure', () => {
    expect(selectionColumns([row({ quota_fresh: false }), row({ quota_pressure: null })])).toEqual({
      quota: false,
      ttft: true,
    });
  });

  it('hides both for an empty list', () => {
    expect(selectionColumns([])).toEqual({ quota: false, ttft: false });
  });
});
