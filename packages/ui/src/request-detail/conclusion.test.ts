import { describe, expect, it } from 'vitest';
import { buildConclusion, type ConclusionInput } from './conclusion.js';

// The conclusion bar's one plain sentence. The apps pass their own `t` and error-label
// lookup, so the builder is tested with an identity-style `t` that interpolates {vars}.
const t = (key: string, vars?: Record<string, string | number>) =>
  key.replace(/\{(\w+)\}/g, (_, name) => String(vars?.[name] ?? ''));
const errorLabel = (errorClass: string) => `<${errorClass}>`;

function input(overrides: Partial<ConclusionInput> = {}): ConclusionInput {
  return {
    status: 'ok',
    stream_outcome: 'completed',
    final_model: 'claude-x',
    lane: 'premium',
    provider_attempts: [{ outcome: 'success' }],
    error: null,
    ...overrides,
  };
}

describe('buildConclusion', () => {
  it('says who completed a successful request and through which lane', () => {
    const c = buildConclusion(input(), { t, errorLabel });
    expect(c).toEqual({
      kind: 'success',
      tone: 'success',
      text: 'Completed by claude-x · Lane premium',
    });
  });

  it('drops the lane part when the record has none', () => {
    expect(buildConclusion(input({ lane: '' }), { t, errorLabel }).text).toBe(
      'Completed by claude-x',
    );
  });

  it('leads a failure with the plain error and counts the candidates that were tried', () => {
    const c = buildConclusion(
      input({
        status: 'error',
        stream_outcome: null,
        final_model: null,
        provider_attempts: [
          { outcome: 'rate_limited' },
          { outcome: 'skipped' },
          { outcome: 'error' },
          { outcome: 'circuit_open' },
        ],
        error: { error_class: 'rate_limited', upstream_status: 429, message: 'usage cap reached' },
      }),
      { t, errorLabel },
    );
    expect(c.kind).toBe('failure');
    expect(c.tone).toBe('danger');
    // skipped candidates were never contacted, so they are not "tried".
    expect(c.text).toBe('<rate_limited>: usage cap reached · Tried 3 candidates');
  });

  it('uses the singular form for one tried candidate and omits the count for none', () => {
    const base = {
      status: 'error' as const,
      final_model: null,
      error: { error_class: 'upstream_error', upstream_status: 500, message: '' },
    };
    expect(
      buildConclusion(input({ ...base, provider_attempts: [{ outcome: 'error' }] }), {
        t,
        errorLabel,
      }).text,
    ).toBe('<upstream_error> · Tried 1 candidate');
    expect(
      buildConclusion(input({ ...base, provider_attempts: [{ outcome: 'skipped' }] }), {
        t,
        errorLabel,
      }).text,
    ).toBe('<upstream_error>');
  });

  it('shortens a long multi-line upstream message and never echoes a bare class as the message', () => {
    const long = `first line of the problem\nsecond line ${'x'.repeat(300)}`;
    const text = buildConclusion(
      input({
        status: 'error',
        final_model: null,
        provider_attempts: [],
        error: { error_class: 'upstream_error', upstream_status: 502, message: long },
      }),
      { t, errorLabel },
    ).text;
    expect(text.startsWith('<upstream_error>: first line of the problem second line')).toBe(true);
    expect(text.length).toBeLessThan(200);
    expect(text).toContain('…');
    const same = buildConclusion(
      input({
        status: 'error',
        final_model: null,
        provider_attempts: [],
        error: { error_class: 'upstream_error', upstream_status: null, message: 'upstream_error' },
      }),
      { t, errorLabel },
    ).text;
    expect(same).toBe('<upstream_error>');
  });

  it('names the account for the Codex organization billing restriction', () => {
    const c = buildConclusion(
      input({
        status: 'error',
        final_model: null,
        provider_attempts: [{ outcome: 'error' }],
        error: { error_class: 'upstream_error', upstream_status: 400, message: 'blocked' },
      }),
      { t, errorLabel, restrictedAccount: 'work@example.com' },
    );
    expect(c.text).toBe('OpenAI blocked Codex usage for work@example.com. · Tried 1 candidate');
    expect(c.tone).toBe('danger');
  });

  it('falls back to a generic failure sentence when an error request carries no error block', () => {
    const c = buildConclusion(
      input({ status: 'error', final_model: null, error: null, provider_attempts: [] }),
      {
        t,
        errorLabel,
      },
    );
    expect(c.kind).toBe('failure');
    expect(c.text).toBe('The response did not complete.');
  });

  it('reports a partial stream plainly', () => {
    for (const outcome of ['incomplete', 'truncated'] as const) {
      const c = buildConclusion(input({ stream_outcome: outcome }), { t, errorLabel });
      expect(c).toEqual({
        kind: 'partial',
        tone: 'warning',
        text: 'Only part of the response was delivered by claude-x · Lane premium',
      });
    }
  });

  it('reports a client that hung up before the end, even when the record says error', () => {
    for (const status of ['ok', 'error'] as const) {
      const c = buildConclusion(input({ status, stream_outcome: 'client_aborted' }), {
        t,
        errorLabel,
      });
      expect(c).toEqual({
        kind: 'aborted',
        tone: 'warning',
        text: 'The client disconnected before the response completed.',
      });
    }
  });

  it('leads an ok request without a recorded stream outcome with the plain outcome, caveat second', () => {
    const c = buildConclusion(input({ stream_outcome: null }), { t, errorLabel });
    expect(c).toEqual({
      kind: 'unverified',
      tone: 'neutral',
      text: 'Completed by claude-x · Lane premium',
      note: 'The request succeeded; stream completion was not recorded.',
    });
  });

  it('adds no caveat line to a verified success', () => {
    const c = buildConclusion(input(), { t, errorLabel });
    expect(c.note).toBeUndefined();
  });

  it('says so when there is no completion evidence at all', () => {
    const c = buildConclusion(
      input({ final_model: null, stream_outcome: null, provider_attempts: [] }),
      {
        t,
        errorLabel,
      },
    );
    expect(c).toEqual({
      kind: 'none',
      tone: 'neutral',
      text: 'No completion evidence was recorded.',
    });
  });
});
