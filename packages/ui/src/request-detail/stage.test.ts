import { describe, expect, it } from 'vitest';
import type { TrailAttempt } from './route-trail.js';
import {
  classificationStrip,
  foldRows,
  protocolLabel,
  stageRows,
  stageSummary,
} from './stage.js';

describe('protocolLabel', () => {
  it('names the four client protocols and says nothing for an unknown one', () => {
    expect(protocolLabel('openai_chat')).toBe('Chat');
    expect(protocolLabel('openai_responses')).toBe('Responses');
    expect(protocolLabel('anthropic_messages')).toBe('Messages');
    expect(protocolLabel('gemini')).toBe('Gemini');
    expect(protocolLabel(null)).toBeNull();
    expect(protocolLabel('smtp')).toBeNull();
  });
});

function attempt(over: Partial<TrailAttempt> & Pick<TrailAttempt, 'model' | 'outcome'>): TrailAttempt {
  return {
    provider: null,
    serving_account: null,
    latency_ms: 100,
    ...over,
  };
}

describe('stageRows', () => {
  it('marks the candidate that answered as served, the rest as not reached', () => {
    const rows = stageRows(
      ['openai-codex/gpt-6', 'deepseek/v4'],
      [attempt({ model: 'openai-codex/gpt-6', provider: 'openai-codex', outcome: 'success', latency_ms: 2400 })],
    );
    expect(rows.map((r) => r.state)).toEqual(['served', 'idle']);
    expect(rows[0]).toMatchObject({
      position: 1,
      provider: 'openai-codex',
      model: 'gpt-6',
      latencyMs: 2400,
    });
  });

  it('a failure then a skip then a success reads failed, skipped, served', () => {
    const rows = stageRows(
      ['a/m1', 'b/m2', 'c/m3', 'd/m4'],
      [
        attempt({
          model: 'a/m1',
          provider: 'a',
          outcome: 'upstream_error',
          error_class: 'upstream_5xx',
          latency_ms: 800,
          error_detail: {
            upstream_status: 503,
            provider_raw: null,
            provider_headers: null,
            cause: null,
            stack: null,
          },
        }),
        attempt({ model: 'b/m2', provider: 'b', outcome: 'skipped', skip_reason: 'capability_vision', latency_ms: 0 }),
        attempt({ model: 'c/m3', provider: 'c', outcome: 'success', latency_ms: 1900 }),
      ],
    );
    expect(rows.map((r) => r.state)).toEqual(['failed', 'skipped', 'served', 'idle']);
    expect(rows[0]).toMatchObject({ errorClass: 'upstream_5xx', upstreamStatus: 503, latencyMs: 800 });
    expect(rows[1]).toMatchObject({ skipReason: 'capability_vision' });
    expect(rows[3]?.latencyMs).toBeNull();
  });

  it('counts the tries on one candidate and keeps the last try', () => {
    const rows = stageRows(
      ['a/m1'],
      [
        attempt({ model: 'a/m1', provider: 'a', outcome: 'timeout', latency_ms: 500 }),
        attempt({ model: 'a/m1', provider: 'a', outcome: 'success', latency_ms: 700 }),
      ],
    );
    expect(rows[0]).toMatchObject({ state: 'served', attempts: 2, latencyMs: 700 });
  });

  it('a served candidate whose stream was cut is partial, not served', () => {
    const rows = stageRows(
      ['a/m1'],
      [attempt({ model: 'a/m1', provider: 'a', outcome: 'success' })],
      { partial: true },
    );
    expect(rows[0]?.state).toBe('partial');
  });

  it('takes the provider from the attempt, else from the name before the slash', () => {
    const rows = stageRows(['gpt-6', 'kimi/k3'], []);
    expect(rows[0]).toMatchObject({ provider: null, model: 'gpt-6' });
    expect(rows[1]).toMatchObject({ provider: 'kimi', model: 'k3' });
  });

  it('keeps the serving account of the attempt', () => {
    const account = { provider_id: 'openai-codex', account: 'work@example.com' };
    const rows = stageRows(
      ['openai-codex/gpt-6'],
      [attempt({ model: 'openai-codex/gpt-6', provider: 'openai-codex', outcome: 'success', serving_account: account })],
    );
    expect(rows[0]?.account).toEqual(account);
  });

  it('appends a tried model the recorded chain does not name, so the answer is never lost', () => {
    const rows = stageRows(
      ['premium', 'balanced'],
      [attempt({ model: 'claude-x', provider: 'anthropic', outcome: 'success' })],
    );
    expect(rows.map((r) => [r.name, r.state])).toEqual([
      ['premium', 'idle'],
      ['balanced', 'idle'],
      ['anthropic/claude-x', 'served'],
    ]);
    expect(rows[2]).toMatchObject({ position: 3, provider: 'anthropic', model: 'claude-x' });
  });

  it('builds rows from the attempts when no candidate chain was recorded', () => {
    const rows = stageRows(
      [],
      [attempt({ model: 'x/m', provider: 'x', outcome: 'success' })],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ state: 'served', name: 'x/m' });
  });
});

describe('foldRows', () => {
  const rows = stageRows(['a/1', 'b/2', 'c/3', 'd/4', 'e/5', 'f/6', 'g/7'], [
    attempt({ model: 'f/6', provider: 'f', outcome: 'success' }),
  ]);

  it('shows the first five and counts the rest', () => {
    const { shown, hidden } = foldRows(rows, false);
    expect(shown).toHaveLength(5);
    expect(hidden).toBe(2);
  });

  it('keeps the served row visible even when it sits behind the fold', () => {
    const { shown } = foldRows(rows, false);
    expect(shown.some((r) => r.state === 'served')).toBe(false); // 6th is hidden by position...
    const withServed = foldRows(rows, false, { keepServed: true });
    expect(withServed.shown.some((r) => r.state === 'served')).toBe(true);
    expect(withServed.hidden).toBe(1);
  });

  it('shows everything when expanded, and nothing is hidden for a short list', () => {
    expect(foldRows(rows, true)).toMatchObject({ hidden: 0 });
    expect(foldRows(rows.slice(0, 3), false)).toMatchObject({ hidden: 0 });
  });
});

describe('classificationStrip', () => {
  const base = {
    decided_by: 'rules' as const,
    eval_triggered: false,
    matched_policy: null as string | null,
  };

  it('rules decided: rules ink, eval and policy not triggered', () => {
    expect(classificationStrip(base)).toEqual([
      { id: 'rules', state: 'decided' },
      { id: 'eval', state: 'idle' },
      { id: 'policy', state: 'idle' },
    ]);
  });

  it('eval decided after rules were unsure: rules ran, eval decided', () => {
    expect(classificationStrip({ ...base, decided_by: 'eval', eval_triggered: true })).toEqual([
      { id: 'rules', state: 'ran' },
      { id: 'eval', state: 'decided' },
      { id: 'policy', state: 'idle' },
    ]);
  });

  it('a matched policy decides when the classifier fell back to a default', () => {
    const strip = classificationStrip({ ...base, decided_by: 'default', matched_policy: 'p1' });
    expect(strip.find((s) => s.id === 'policy')?.state).toBe('decided');
    expect(strip.find((s) => s.id === 'rules')?.state).toBe('ran');
  });

  it('an eval that ran and failed open leaves the fallback visible', () => {
    const strip = classificationStrip({ ...base, decided_by: 'fallback', eval_triggered: true });
    expect(strip.find((s) => s.id === 'eval')?.state).toBe('ran');
    expect(strip.find((s) => s.id === 'rules')?.state).toBe('ran');
  });
});

describe('stageSummary', () => {
  const served = stageRows(['a/m1', 'b/m2'], [
    attempt({ model: 'a/m1', provider: 'a', outcome: 'timeout', latency_ms: 500 }),
    attempt({ model: 'b/m2', provider: 'b', outcome: 'success', latency_ms: 900 }),
  ]);

  it('counts attempts and fallbacks', () => {
    expect(stageSummary(served)).toEqual({
      attempts: 2,
      fallbacks: 1,
      servedIndex: 1,
    });
  });

  it('no served row: servedIndex is -1', () => {
    expect(stageSummary(stageRows(['a/m1'], [attempt({ model: 'a/m1', provider: 'a', outcome: 'timeout' })]))).toEqual({
      attempts: 1,
      fallbacks: 0,
      servedIndex: -1,
    });
  });

  it('skipped candidates are not attempts and not fallbacks', () => {
    const rows = stageRows(['a/m1', 'b/m2'], [
      attempt({ model: 'a/m1', provider: 'a', outcome: 'skipped', skip_reason: 'x' }),
      attempt({ model: 'b/m2', provider: 'b', outcome: 'success' }),
    ]);
    expect(stageSummary(rows)).toMatchObject({ attempts: 1, fallbacks: 0, servedIndex: 1 });
  });
});
