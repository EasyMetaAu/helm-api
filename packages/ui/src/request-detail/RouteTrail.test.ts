import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import RouteTrail from './RouteTrail.svelte';
import type { TrailDeps, TrailDetail } from './route-trail.js';

const t = (key: string, vars?: Record<string, string | number>): string =>
  key.replace(/\{(\w+)\}/g, (_, name: string) => String(vars?.[name] ?? `{${name}}`));

const deps: TrailDeps = {
  t,
  accountLabel: (a) => a.account,
  accountTitle: () => undefined,
  candidateAccountLabel: (_p, account) => account,
  codeLabel: (code) =>
    ({ success: 'Success', error: 'Error', skipped: 'Skipped', rate_limited: 'Rate limited' })[
      code
    ] ?? code,
  enumLabel: (_g, v) => v,
  isRestriction: () => false,
  duration: (ms) => `${ms}ms`,
};

const account = { kind: 'oauth', provider_id: 'openai-codex', account: 'main@example.com' };
const selection = {
  strategy: 'use_expiring',
  reason: 'sticky_hit',
  captured_at_ms: 0,
  omitted_candidates: 0,
  candidates: [
    {
      account: 'other@example.com',
      selected: false,
      priority: 1,
      exclusion: 'cooldown',
      quota_fresh: true,
      quota_pressure: 40,
      expiring_value: null,
      next_reset_ms: null,
      ttft_ms: null,
      tokens_per_second: null,
    },
    {
      account: 'main@example.com',
      selected: true,
      priority: 1,
      exclusion: null,
      quota_fresh: true,
      quota_pressure: 17,
      expiring_value: null,
      next_reset_ms: null,
      ttft_ms: null,
      tokens_per_second: null,
    },
  ],
};

function detail(over: Partial<TrailDetail> = {}): TrailDetail {
  return {
    status: 'ok',
    stream_outcome: 'completed',
    lane: 'gpt-astra',
    serving_account: { ...account, selection } as never,
    classifier_output: {
      task_type: 'passthrough',
      complexity: 'passthrough',
      confidence: 1,
      decided_by: 'default',
      rules_confidence: null,
      matched_dimensions: [],
      constraints: {},
    },
    eval_triggered: false,
    eval_cache_hit: null,
    eval_model: null,
    eval_latency_ms: null,
    eval_fallback_reason: null,
    matched_policy: null,
    policy_reason: null,
    lane_candidates: ['openai-codex/gpt-6.3-astra', 'openai/gpt-6.3-astra', 'deepseek/flash'],
    provider_attempts: [
      {
        model: 'gpt-6.3-astra',
        provider: 'openai-codex',
        provider_model: 'gpt-6.3-astra',
        serving_account: { ...account } as never,
        outcome: 'success',
        latency_ms: 2300,
        error_detail: null,
      },
    ],
    ...over,
  };
}

describe('RouteTrail', () => {
  it('is one flat list of steps, with the steps that did not run as short grey rows', () => {
    render(RouteTrail, { detail: detail(), deps });
    for (const id of [
      'chain-classifier',
      'chain-eval',
      'chain-policy',
      'chain-lanes',
      'chain-attempts',
    ]) {
      expect(screen.getByTestId(id)).toBeInTheDocument();
    }
    expect(screen.getByTestId('chain-eval')).toHaveTextContent('not triggered');
    expect(screen.getByTestId('chain-policy')).toHaveTextContent('— none');
    expect(within(screen.getByTestId('chain-eval')).queryByRole('heading')).toBeNull();
    expect(screen.getByTestId('route-trail').querySelectorAll('details')).toHaveLength(0);
  });

  it('numbers every candidate and marks the one that served', () => {
    render(RouteTrail, { detail: detail(), deps });
    const lanes = screen.getByTestId('chain-lanes');
    expect(
      within(lanes)
        .getAllByTestId('lane-candidate')
        .map((n) => n.textContent?.trim()),
    ).toEqual(['openai-codex/gpt-6.3-astra', 'openai/gpt-6.3-astra', 'deepseek/flash']);
    expect(lanes).toHaveTextContent(/1\s*openai-codex\/gpt-6\.3-astra/);
    expect(lanes).toHaveTextContent(/3\s*deepseek\/flash/);
    expect(lanes.querySelector('li[data-state="used"]')).toHaveTextContent('openai-codex/gpt-6.3-astra');
    expect(within(lanes).queryByTestId('lane-candidates-more')).toBeNull();
  });

  it('shows all of up to 12 candidates, and folds a longer chain to 8 plus a labelled button', async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `m${i + 1}`);
    const { unmount } = render(RouteTrail, { detail: detail({ lane_candidates: twelve }), deps });
    expect(screen.getAllByTestId('lane-candidate')).toHaveLength(12);
    expect(screen.queryByTestId('lane-candidates-more')).toBeNull();
    unmount();
    const fifteen = Array.from({ length: 15 }, (_, i) => `m${i + 1}`);
    render(RouteTrail, { detail: detail({ lane_candidates: fifteen }), deps });
    expect(screen.getAllByTestId('lane-candidate')).toHaveLength(8);
    const more = screen.getByTestId('lane-candidates-more');
    expect(more.tagName).toBe('BUTTON');
    expect(more).toHaveTextContent('Show the other 7');
    await fireEvent.click(more);
    expect(screen.getAllByTestId('lane-candidate')).toHaveLength(15);
    expect(more).toHaveTextContent('Show fewer');
  });

  it('shows the account selection under the attempt that served, visible, with no disclosure', () => {
    render(RouteTrail, { detail: detail(), deps });
    const rows = screen.getAllByTestId('attempt-row');
    expect(within(rows[0]!).getByTestId('account-selection')).toBeInTheDocument();
    expect(within(rows[0]!).getByTestId('selection-chosen')).toHaveTextContent('main@example.com');
    expect(within(rows[0]!).getByTestId('account-selection-summary').textContent).not.toMatch(
      /sticky_hit|use_expiring/,
    );
  });

  it('puts the selection under the serving attempt, not under an earlier failed one', () => {
    render(RouteTrail, {
      detail: detail({
        provider_attempts: [
          {
            model: 'a',
            provider: 'openai',
            serving_account: null,
            outcome: 'rate_limited',
            latency_ms: 10,
            error_class: 'rate_limited',
            error_detail: null,
          },
          {
            model: 'gpt-6.3-astra',
            provider: 'openai-codex',
            serving_account: { ...account } as never,
            outcome: 'success',
            latency_ms: 20,
            error_detail: null,
          },
        ],
      }),
      deps,
    });
    const rows = screen.getAllByTestId('attempt-row');
    expect(within(rows[0]!).queryByTestId('account-selection')).toBeNull();
    expect(within(rows[1]!).getByTestId('account-selection')).toBeInTheDocument();
  });

  it('shows the error of a failed attempt as text, and folds only the raw upstream body', async () => {
    render(RouteTrail, {
      detail: detail({
        status: 'error',
        stream_outcome: null,
        serving_account: null,
        provider_attempts: [
          {
            model: 'a',
            provider: 'openai',
            serving_account: null,
            outcome: 'upstream_rejected',
            latency_ms: 396,
            error_class: 'upstream_rejected',
            error_detail: {
              upstream_status: 401,
              message: 'Native media request failed',
              provider_raw: { error: { code: 'invalid_api_key' } },
              provider_headers: null,
              cause: null,
              stack: null,
            },
          },
        ],
      }),
      deps,
    });
    const box = screen.getByTestId('attempt-error-detail');
    expect(box).toHaveTextContent('HTTP 401');
    expect(box).toHaveTextContent('Native media request failed');
    expect(box).not.toHaveTextContent('invalid_api_key');
    await fireEvent.click(within(box).getByRole('button', { name: /Raw upstream response/ }));
    expect(box).toHaveTextContent('invalid_api_key');
    expect(screen.getByTestId('chain-attempts').className).toContain('bg-danger-soft');
  });
});
