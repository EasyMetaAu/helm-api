import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import type { RequestDetail } from '$lib/api/requests.js';
import { DecisionChain } from '@helm/ui';
import { adminDetailDeps } from '$lib/request-detail-deps.js';

const deps = adminDetailDeps(false, (key) => key);

// DecisionChain visualises, in order, the trail the backend recorded:
//   classifier output (incl. confidence + matched_dimensions)
//   -> eval (triggered / cache hit)
//   -> matched policy
//   -> lane candidate chain
//   -> provider attempts (incl. outcome / skip_reason / latency)
// CLAUDE.md Principle 5: the classification-stage decision (`decided_by`) and the
// execution-stage provider fallback are shown in SEPARATE sections.

function detail(overrides: Partial<RequestDetail> = {}): RequestDetail {
  return {
    request_id: 'req_1',
    trace_id: 'tr_1',
    ts: '',
    key_prefix: 'helm_live_ab12',
    key_name: null,
    key_id: null,
    session: null,
    requested_model: 'gpt-4o',
    reasoning_effort: null,
    served_provider: 'anthropic',
    serving_account: { provider_id: 'anthropic', account: 'claude-team-a' },
    account_trail: [],
    final_model: 'claude-x',
    lane: 'premium',
    status: 'ok',
    stream_outcome: 'completed',
    latency_ms: 460,
    request_body_bytes: null,
    request_meta: {},
    payload_summary: 'payload withheld (redacted)',
    classifier_output: {
      task_type: 'coding',
      complexity: 'high',
      confidence: 0.87,
      decided_by: 'eval',
      rules_confidence: 0.05,
      matched_dimensions: ['has_code_fence', 'long_context'],
      constraints: { require_tools: true, require_json: false },
    },
    eval_triggered: true,
    eval_cache_hit: false,
    eval_model: 'gpt-4o-mini',
    eval_latency_ms: 1234,
    eval_fallback_reason: null,
    matched_policy: 'policy_coding_premium',
    policy_reason: null,
    lane_candidates: ['premium', 'balanced', 'economy'],
    provider_attempts: [
      {
        model: 'gpt-x',
        provider: 'openai',
        provider_model: 'gpt-x',
        serving_account: null,
        outcome: 'error',
        latency_ms: 120,
        error_class: 'upstream_error',
        error_detail: {
          upstream_status: 429,
          message: 'upstream returned 429',
          provider_raw: { error: { message: 'rate limit exceeded', type: 'rate_limit_error' } },
          provider_headers: { 'x-request-id': 'req_upstream_1' },
          cause: { code: 'ECONNRESET', message: 'socket closed' },
          stack: 'UpstreamError: upstream returned 429',
        },
      },
      {
        model: 'claude-x',
        provider: 'anthropic',
        provider_model: 'claude-x',
        serving_account: { provider_id: 'anthropic', account: 'claude-team-a' },
        outcome: 'success',
        latency_ms: 90_000,
        error_detail: null,
      },
      {
        model: 'small-x',
        provider: 'local',
        provider_model: 'small-x',
        serving_account: null,
        outcome: 'skipped',
        skip_reason: 'capability_unsatisfiable',
        latency_ms: 0,
        error_detail: null,
      },
    ],
    response_meta: { model_alias: 'claude-x' },
    error: null,
    cost_breakdown: { routing_usd: 0, eval_usd: 0, completion_usd: 0.01, total_usd: 0.01 },
    usage: {
      measurement: 'reported',
      input: 1200,
      output: 340,
      cached: 800,
      cacheCreation: 64,
      nonCached: 400,
      total: 1540,
    },
    tps: 200,
    generation_ms: 1700,
    ttfb_ms: 460,
    ...overrides,
  };
}

// The step-by-step list is folded under the routing stage (it stays in the DOM, hidden);
// the tests that read it by role open it first, as a person would.
async function openSteps(): Promise<void> {
  const toggle = screen.getByTestId('stage-steps-toggle');
  // A failed or fallen-back request opens the list by itself; do not close it again.
  if (toggle.getAttribute('aria-expanded') !== 'true') await fireEvent.click(toggle);
}

const FIRST_TRY = [
  {
    model: 'claude-x',
    provider: 'anthropic',
    provider_model: 'claude-x',
    serving_account: { provider_id: 'anthropic', account: 'claude-team-a' },
    outcome: 'success',
    latency_ms: 900,
    error_detail: null,
  },
] as RequestDetail['provider_attempts'];

describe('DecisionChain', () => {
  it('labels a committed attempt as partial when its stream later fails', () => {
    render(DecisionChain, {
      deps,
      detail: detail({ status: 'error', stream_outcome: 'failed' }),
    });

    const servedAttempt = screen.getAllByTestId('attempt-row')[1];
    expect(within(servedAttempt).getByText('partial')).toBeInTheDocument();
    expect(within(servedAttempt).queryByText('Success')).not.toBeInTheDocument();
  });

  it('renders classifier output with confidence and matched dimensions', () => {
    render(DecisionChain, { deps, detail: detail() });
    const cls = screen.getByTestId('chain-classifier');
    expect(within(cls).getByText(/Coding/)).toBeInTheDocument();
    expect(within(cls).getByText(/high/)).toBeInTheDocument();
    expect(within(cls).getByText(/0\.87/)).toBeInTheDocument();
    expect(within(cls).getByText(/has_code_fence/)).toBeInTheDocument();
    expect(within(cls).getByText(/long_context/)).toBeInTheDocument();
  });

  it('shows eval triggered + cache-hit state distinctly from execution fallback', () => {
    render(DecisionChain, { deps, detail: detail() });
    const evalSec = screen.getByTestId('chain-eval');
    expect(within(evalSec).getByText(/triggered/i)).toBeInTheDocument();
    expect(within(evalSec).getByText(/miss/i)).toBeInTheDocument();
  });

  it('shows WHICH model ran eval, its latency, and the eval verdict it produced', () => {
    render(DecisionChain, { deps, detail: detail() });
    const evalSec = screen.getByTestId('chain-eval');
    // The eval model name + latency answer "which model evaluated, how long".
    expect(within(evalSec).getByText('gpt-4o-mini')).toBeInTheDocument();
    expect(within(evalSec).getByText(/1\.2s/)).toBeInTheDocument();
    // The eval verdict is restated here, attributed, so it is not mistaken for rules.
    const verdict = within(evalSec).getByTestId('eval-verdict');
    expect(verdict).toHaveTextContent('Coding');
    expect(verdict).toHaveTextContent('high');
    expect(verdict).toHaveTextContent('0.87');
  });

  it('attributes the classifier verdict to its decision source (eval vs rules)', () => {
    render(DecisionChain, { deps, detail: detail() });
    expect(screen.getByTestId('chain-decided-by')).toHaveTextContent(/eval/i);
    // A rules-decided request attributes to Layer-1 rules instead.
    render(DecisionChain, {
      deps,
      detail: detail({
        classifier_output: {
          task_type: 'chat',
          complexity: 'low',
          confidence: 0.95,
          decided_by: 'rules',
          rules_confidence: 0.95,
          matched_dimensions: [],
          constraints: {},
        },
        eval_triggered: false,
        eval_model: null,
        eval_latency_ms: null,
      }),
    });
    expect(screen.getAllByTestId('chain-decided-by')[1]).toHaveTextContent(/rules/i);
    // No escalation line on a rules-decided request (the confidence IS Layer-1's).
    expect(screen.queryAllByTestId('rules-escalation')).toHaveLength(1); // only the eval-decided render
  });

  it('explains WHY eval ran: shows the low Layer-1 gate confidence next to the eval verdict', () => {
    render(DecisionChain, { deps, detail: detail() });
    const cls = screen.getByTestId('chain-classifier');
    const esc = within(cls).getByTestId('rules-escalation');
    // The 0.87 above is the EVAL model's confidence; Layer-1's was 0.05 — the
    // line must surface the gate value so they cannot be conflated.
    expect(esc).toHaveTextContent('0.05');
    expect(esc).toHaveTextContent(/uncertain/i);
  });

  it('eval-decided record with no rules confidence does not pretend Layer 1 was uncertain', () => {
    render(DecisionChain, {
      deps,
      detail: detail({
        classifier_output: {
          task_type: 'coding',
          complexity: 'high',
          confidence: 0.87,
          decided_by: 'eval',
          rules_confidence: null,
          matched_dimensions: [],
          constraints: {},
        },
      }),
    });
    const esc = screen.getByTestId('rules-escalation');
    expect(esc).toHaveTextContent(/did not report confidence/i);
    expect(esc).toHaveTextContent(/disabled or legacy/i);
    expect(esc).not.toHaveTextContent(/\d\.\d\d/); // no fabricated number
  });

  it('explains the eval_disabled fallback without assuming the terminal lane is balanced', () => {
    render(DecisionChain, {
      deps,
      detail: detail({
        classifier_output: {
          task_type: 'chat',
          complexity: 'standard',
          confidence: 0.2,
          decided_by: 'fallback',
          rules_confidence: 0.2,
          matched_dimensions: [],
          constraints: {},
        },
        eval_triggered: false,
        eval_cache_hit: null,
        eval_model: null,
        eval_latency_ms: null,
        eval_fallback_reason: 'eval_disabled',
      }),
    });
    const evalSec = screen.getByTestId('chain-eval');
    expect(within(evalSec).getByText(/not triggered/i)).toBeInTheDocument();
    const note = within(evalSec).getByTestId('eval-disabled-note');
    expect(note).toHaveTextContent(/disabled/i);
    expect(note).toHaveTextContent(/terminal fallback lane/i);
    expect(note).not.toHaveTextContent(/balanced/i);
  });

  it('explains rules_and_eval_disabled without pretending rules were uncertain', () => {
    render(DecisionChain, {
      deps,
      detail: detail({
        classifier_output: {
          task_type: 'chat',
          complexity: 'standard',
          confidence: 0,
          decided_by: 'fallback',
          rules_confidence: null,
          matched_dimensions: [],
          constraints: {},
        },
        eval_triggered: false,
        eval_cache_hit: null,
        eval_model: null,
        eval_latency_ms: null,
        eval_fallback_reason: 'rules_and_eval_disabled',
      }),
    });

    const classifier = screen.getByTestId('chain-classifier');
    expect(within(classifier).getByTestId('chain-decided-by')).toHaveTextContent(
      /terminal fallback lane/i,
    );
    expect(within(classifier).getByTestId('chain-decided-by')).not.toHaveTextContent(/uncertain/i);
    expect(within(classifier).getByTestId('chain-decided-by')).not.toHaveTextContent(/balanced/i);

    const evalSec = screen.getByTestId('chain-eval');
    const note = within(evalSec).getByTestId('classification-disabled-note');
    expect(note).toHaveTextContent(/both Layer-1 rules and Layer-2 eval are disabled/i);
    expect(note).toHaveTextContent(/terminal fallback lane/i);
    expect(note).not.toHaveTextContent(/balanced/i);
  });

  it('explains an eval that ran then failed open without assuming a balanced fallback', () => {
    render(DecisionChain, {
      deps,
      detail: detail({
        classifier_output: {
          task_type: 'chat',
          complexity: 'standard',
          confidence: 0.2,
          decided_by: 'fallback',
          rules_confidence: 0.2,
          matched_dimensions: [],
          constraints: {},
        },
        eval_triggered: true,
        eval_cache_hit: false,
        eval_model: 'gpt-4o-mini',
        eval_latency_ms: 50,
        eval_fallback_reason: 'eval_timeout',
      }),
    });
    const evalSec = screen.getByTestId('chain-eval');
    const failed = within(evalSec).getByTestId('eval-failed');
    expect(failed).toHaveTextContent(/timed out/i);
    expect(failed).toHaveTextContent(/terminal fallback lane/i);
    expect(failed).not.toHaveTextContent(/balanced/i);
    // No verdict line on the failed-open path (eval produced no verdict).
    expect(within(evalSec).queryByTestId('eval-verdict')).toBeNull();
  });

  it('renders the matched policy', () => {
    render(DecisionChain, { deps, detail: detail() });
    expect(screen.getByTestId('chain-policy')).toHaveTextContent('policy_coding_premium');
  });

  it('shows every candidate up to 12, and folds a longer chain to 8 plus a labelled button', async () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `m${i + 1}`);
    const { unmount } = render(DecisionChain, { deps, detail: detail({ lane_candidates: twelve }) });
    expect(screen.getAllByTestId('lane-candidate')).toHaveLength(12);
    expect(screen.queryByTestId('lane-candidates-more')).toBeNull();
    unmount();
    const many = Array.from({ length: 15 }, (_, i) => `m${i + 1}`);
    render(DecisionChain, { deps, detail: detail({ lane_candidates: many }) });
    const lanes = screen.getByTestId('chain-lanes');
    expect(
      within(lanes)
        .getAllByTestId('lane-candidate')
        .map((n) => n.textContent?.trim()),
    ).toEqual(many.slice(0, 8));
    const more = within(lanes).getByTestId('lane-candidates-more');
    expect(more.tagName).toBe('BUTTON');
    expect(more).toHaveTextContent('Show the other 7');
    await fireEvent.click(more);
    expect(within(lanes).getAllByTestId('lane-candidate')).toHaveLength(15);
  });

  it('does not repeat identical task/complexity badges (passthrough · passthrough)', () => {
    render(DecisionChain, {
      deps,
      detail: detail({
        classifier_output: {
          ...detail().classifier_output,
          task_type: 'passthrough',
          complexity: 'passthrough',
        },
      }),
    });
    const classifier = screen.getByTestId('chain-classifier');
    expect(within(classifier).getAllByText('Pass-through')).toHaveLength(1);
  });

  it('renders the lane candidate chain in order', () => {
    render(DecisionChain, { deps, detail: detail() });
    const lanes = screen.getByTestId('chain-lanes');
    const items = within(lanes).getAllByTestId('lane-candidate');
    expect(items.map((n) => n.textContent?.trim())).toEqual(['premium', 'balanced', 'economy']);
  });

  // A single-candidate chain is NOT a truncated chain — routing pinned it on purpose
  // (stateful Responses continuation, explicit model, image model). Without the
  // recorded reason the card reads like a bug, which is exactly how it was reported.
  it('explains a pinned single-candidate chain with the recorded reason', () => {
    render(DecisionChain, {
      deps,
      detail: detail({
        lane_candidates: ['openai-codex/gpt-5.6-terra'],
        policy_reason: 'stateful Responses continuation',
      }),
    });
    const lanes = screen.getByTestId('chain-lanes');
    expect(within(lanes).getAllByTestId('lane-candidate')).toHaveLength(1);
    const pin = within(lanes).getByTestId('lane-pin-reason');
    expect(pin).toHaveTextContent(/conversation continuation/i);
    expect(within(pin).getByTitle('stateful Responses continuation')).toBeInTheDocument();
  });

  it('keeps an unmapped pin reason readable instead of blank', () => {
    render(DecisionChain, {
      deps,
      detail: detail({ lane_candidates: ['x'], policy_reason: 'some future reason' }),
    });
    expect(screen.getByTestId('lane-pin-reason')).toHaveTextContent('some future reason');
  });

  // A multi-candidate chain needs no explanation — the reason line would be noise.
  it('omits the pin note when the chain really has fallbacks', () => {
    render(DecisionChain, { deps, detail: detail({ policy_reason: 'explicit lane passthrough' }) });
    expect(screen.queryByTestId('lane-pin-reason')).toBeNull();
  });

  it('renders each provider attempt with outcome, skip_reason and latency', () => {
    render(DecisionChain, { deps, detail: detail() });
    const attempts = screen.getByTestId('chain-attempts');
    const rows = within(attempts).getAllByTestId('attempt-row');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent(/error/i);
    expect(rows[0]).toHaveTextContent('120');
    expect(rows[1]).toHaveTextContent(/success/i);
    expect(rows[1]).toHaveTextContent('claude-team-a');
    expect(rows[1]).toHaveTextContent('1.5min');
    expect(rows[2]).toHaveTextContent(/skipped/i);
    // Codes render as human labels; the raw code is preserved in the title tooltip.
    expect(rows[2]).toHaveTextContent('No compatible model');
    expect(within(rows[2]).getByTitle('capability_unsatisfiable')).toBeInTheDocument();
  });

  it('shows why an attempt failed as text, and folds only the raw upstream body', async () => {
    render(DecisionChain, { deps, detail: detail() });
    await openSteps();
    const attempts = screen.getByTestId('chain-attempts');
    const rows = within(attempts).getAllByTestId('attempt-row');
    // The first attempt failed: its detail is the only record of WHY.
    const detailEl = within(rows[0]).getByTestId('attempt-error-detail');
    expect(detailEl).toHaveTextContent('429');
    expect(detailEl).toHaveTextContent('upstream returned 429');
    // The credential-safe raw upstream body stays behind the "raw" fold until asked for.
    expect(detailEl).not.toHaveTextContent('rate limit exceeded');
    await fireEvent.click(within(detailEl).getByRole('button', { name: 'Raw upstream response' }));
    expect(detailEl).toHaveTextContent('rate limit exceeded');
    expect(detailEl).toHaveTextContent('req_upstream_1');
    expect(detailEl).toHaveTextContent('ECONNRESET');
    expect(detailEl).toHaveTextContent('UpstreamError');
    // A successful attempt has no detail panel.
    expect(within(rows[1]).queryByTestId('attempt-error-detail')).toBeNull();
  });

  it('keeps classification-stage and execution-stage fallback in separate sections (Principle 5)', () => {
    render(DecisionChain, { deps, detail: detail() });
    // Two clearly distinct regions exist; the classifier section is not the
    // attempts section.
    expect(screen.getByTestId('chain-classifier')).toBeInTheDocument();
    expect(screen.getByTestId('chain-attempts')).toBeInTheDocument();
    expect(screen.getByTestId('chain-classifier')).not.toBe(screen.getByTestId('chain-attempts'));
  });
  it('collapses the steps that did not run into one muted line', async () => {
    render(DecisionChain, {
      deps,
      detail: detail({ eval_triggered: false, eval_model: null, matched_policy: null }),
    });
    await openSteps();
    const evalStep = screen.getByTestId('chain-eval');
    expect(evalStep).toHaveTextContent(/not triggered/i);
    expect(within(evalStep).queryByText('model:')).toBeNull();
    expect(within(evalStep).queryByRole('heading')).toBeNull();
    const policy = screen.getByTestId('chain-policy');
    expect(policy).toHaveTextContent('— none');
    expect(within(policy).queryByRole('heading')).toBeNull();
    // A step that did run keeps its heading.
    expect(within(screen.getByTestId('chain-classifier')).getByRole('heading')).toBeInTheDocument();
  });

  it('highlights the attempts step when the request failed, and no step when it succeeded', () => {
    const { unmount } = render(DecisionChain, {
      deps,
      detail: detail({ status: 'error', stream_outcome: null }),
    });
    expect(screen.getByTestId('chain-attempts').className).toContain('bg-danger-soft');
    expect(screen.getByTestId('chain-lanes').className).not.toContain('bg-danger-soft');
    unmount();
    render(DecisionChain, { deps, detail: detail() });
    expect(screen.getByTestId('chain-attempts').className).not.toContain('bg-danger-soft');
  });

  it('highlights the candidate chain when nothing could be tried', () => {
    render(DecisionChain, {
      deps,
      detail: detail({ status: 'error', stream_outcome: null, provider_attempts: [] }),
    });
    expect(screen.getByTestId('chain-lanes').className).toContain('bg-danger-soft');
  });

  it('links lanes and the matched policy only when the page provides links', async () => {
    const { unmount } = render(DecisionChain, { deps, detail: detail() });
    await openSteps();
    expect(within(screen.getByTestId('chain-lanes')).queryByRole('link')).toBeNull();
    expect(within(screen.getByTestId('chain-policy')).queryByRole('link')).toBeNull();
    unmount();
    render(DecisionChain, {
      deps: adminDetailDeps(false, (key) => key, {
        lane: (name: string) => `/lanes?lane=${name}`,
        policy: (id: string) => `/policies?rule=${id}`,
      }),
      detail: detail(),
    });
    await openSteps();
    expect(
      within(screen.getByTestId('chain-lanes'))
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual(['/lanes?lane=premium', '/lanes?lane=balanced', '/lanes?lane=economy']);
    expect(within(screen.getByTestId('chain-policy')).getByRole('link')).toHaveAttribute(
      'href',
      '/policies?rule=policy_coding_premium',
    );
  });
});

// The recorded chain names the candidate MODELS in order (the shared fixture above keeps the
// older lane-name shape, whose rows are simply "not reached").
const CHAIN = ['openai/gpt-x', 'anthropic/claude-x', 'local/small-x'];

describe('DecisionChain routing stage', () => {
  it('draws the request, the candidates in order and the result in one stage', () => {
    render(DecisionChain, { deps, detail: detail() });
    const stage = screen.getByTestId('routing-stage');
    expect(within(stage).getByTestId('stage-request')).toHaveTextContent('helm_live_ab12');
    expect(within(stage).getByTestId('stage-request')).toHaveTextContent('gpt-4o');
    const result = within(stage).getByTestId('stage-result');
    expect(result).toHaveTextContent('claude-x');
    expect(result).toHaveTextContent('claude-team-a');
    expect(result).toHaveTextContent('Succeeded');
    // the wires are decoration: hidden from assistive technology
    expect(stage.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });

  it('names the recorded client with its logo and keeps the key beneath it', () => {
    render(DecisionChain, {
      deps,
      detail: detail({ client_kind: 'claude_code', key_name: 'ci-bot' }),
    });
    const node = screen.getByTestId('stage-request');
    expect(within(node).getByTestId('stage-request-name')).toHaveTextContent('Claude Code');
    expect(node).toHaveTextContent('ci-bot');
    expect(node.querySelector('[data-ui="brand-icon"]')).not.toHaveAttribute('data-fallback');
  });

  it('shows the key alone when the client is unknown, as before', () => {
    render(DecisionChain, { deps, detail: detail({ client_kind: 'unknown', key_name: 'ci-bot' }) });
    const node = screen.getByTestId('stage-request');
    expect(within(node).getByTestId('stage-request-name')).toHaveTextContent('ci-bot');
    expect(node.querySelector('[data-ui="brand-icon"]')).toHaveAttribute('data-fallback', 'true');
  });

  it('marks the stage that decided and keeps classification apart from the candidates', () => {
    render(DecisionChain, { deps, detail: detail() });
    expect(screen.getByTestId('stage-strip-eval')).toHaveAttribute('data-state', 'decided');
    expect(screen.getByTestId('stage-strip-rules')).toHaveAttribute('data-state', 'ran');
    expect(screen.getByTestId('stage-strip-policy')).toHaveAttribute('data-state', 'decided');
    // the classification strip and the candidate rows are different regions (Principle 5)
    expect(screen.getByTestId('stage-strip').contains(screen.getByTestId('stage-rows'))).toBe(
      false,
    );
  });

  it('gives every candidate its state: failed (red tag), served, skipped', () => {
    render(DecisionChain, { deps, detail: detail({ lane_candidates: CHAIN }) });
    const rows = screen.getAllByTestId('stage-row');
    expect(rows.map((row) => row.getAttribute('data-state'))).toEqual([
      'failed',
      'served',
      'skipped',
    ]);
    expect(within(rows[0] as HTMLElement).getByTestId('stage-row-tag')).toHaveTextContent(
      'Provider error',
    );
    expect(within(rows[0] as HTMLElement).getByText('HTTP 429')).toBeInTheDocument();
    expect(rows[2]).toHaveTextContent('No compatible model');
  });

  it('says in one plain sentence who answered, and counts the attempts', () => {
    render(DecisionChain, { deps, detail: detail({ lane_candidates: CHAIN }) });
    expect(screen.getByTestId('stage-sentence')).toHaveTextContent('claude-x answered in');
    expect(screen.getByTestId('stage-sentence')).toHaveTextContent('after 1 fallback');
    expect(screen.getByTestId('stage-stat-attempts')).toHaveTextContent('2');
    expect(screen.getByTestId('stage-stat-fallbacks')).toHaveTextContent('1');
  });

  it('folds the step-by-step trace after a clean first try, and the toggle opens it', async () => {
    render(DecisionChain, { deps, detail: detail({ provider_attempts: FIRST_TRY }) });
    const toggle = screen.getByTestId('stage-steps-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('chain-attempts')).toBeVisible();
  });

  it('opens the step-by-step trace by itself when an attempt fell back', () => {
    render(DecisionChain, { deps, detail: detail() });
    expect(screen.getByTestId('stage-steps-toggle')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByTestId('chain-attempts')).toBeVisible();
  });

  it('opens the step-by-step trace by itself when the request failed', () => {
    render(DecisionChain, {
      deps,
      detail: detail({ status: 'error', stream_outcome: null, provider_attempts: FIRST_TRY }),
    });
    expect(screen.getByTestId('stage-steps-toggle')).toHaveAttribute('aria-expanded', 'true');
  });

  it('says nothing answered when the request failed', () => {
    render(DecisionChain, {
      deps,
      detail: detail({
        status: 'error',
        stream_outcome: null,
        provider_attempts: [],
        final_model: null,
        served_provider: null,
        serving_account: null,
      }),
    });
    expect(screen.getByTestId('stage-sentence')).toHaveTextContent(
      'No model answered this request',
    );
    expect(screen.getByTestId('stage-result-tag')).toHaveTextContent('Failed');
  });
});

describe('DecisionChain account selection', () => {
  const selection = {
    strategy: 'use_expiring',
    reason: 'sticky_hit',
    captured_at_ms: 1,
    omitted_candidates: 0,
    candidates: [
      {
        account: 'claude-team-b',
        selected: false,
        priority: 1,
        exclusion: 'unsupported_model',
        quota_fresh: true,
        quota_pressure: 7,
        expiring_value: null,
        next_reset_ms: null,
        ttft_ms: null,
        tokens_per_second: null,
      },
      {
        account: 'claude-team-a',
        selected: true,
        priority: 1,
        exclusion: null,
        quota_fresh: true,
        quota_pressure: 21,
        expiring_value: null,
        next_reset_ms: null,
        ttft_ms: null,
        tokens_per_second: null,
      },
    ],
  } as const;

  it('answers "why this account?" under the serving attempt, in words, without a toggle', () => {
    render(DecisionChain, {
      deps,
      detail: detail({
        lane_candidates: CHAIN,
        serving_account: {
          provider_id: 'anthropic',
          account: 'claude-team-a',
          selection: { ...selection, candidates: [...selection.candidates] },
        },
      }),
    });
    // The routing stage opens the pool in place under the row that answered; the step list
    // does not repeat it.
    const served = screen
      .getAllByTestId('stage-row')
      .find((row) => row.getAttribute('data-state') === 'served');
    expect(served).toBeDefined();
    const box = within(served as HTMLElement).getByTestId('account-selection');
    expect(box).toHaveTextContent('Kept the account this conversation already used');
    expect(box).toHaveTextContent('Use quota that expires soonest');
    expect(box).not.toHaveTextContent(/sticky_hit|use_expiring|unsupported_model/);
    expect(within(box).getByTestId('selection-chosen')).toHaveTextContent('claude-team-a');
    expect(box).toHaveTextContent('Does not offer this model');
    expect(screen.getAllByTestId('account-selection')).toHaveLength(1);
    expect(screen.getByTestId('chain-attempts').querySelector('details')).toBeNull();
  });
});
