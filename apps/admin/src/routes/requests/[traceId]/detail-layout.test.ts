import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { replaceState } from '$app/navigation';
import type { RequestDetail } from '$lib/api/requests.js';
import { resetMockPage, setMockPage } from '$lib/test/app-stores.mock';
import DetailPage from './+page.svelte';

// The request detail layout: conclusion bar, entity links, previous/next, content tabs
// and the two-column body. The data clients are mocked; nothing here recomputes routing.

const listRequests = vi.fn();
const listKeys = vi.fn();
vi.mock('$lib/api/requests.js', () => ({
  listRequests: (...args: unknown[]) => listRequests(...args),
  getRequestPayloadPart: vi.fn(),
  rebuildSessionTranscript: vi.fn(),
  replayRequest: vi.fn(),
}));
vi.mock('$lib/api/keys.js', () => ({ listKeys: (...args: unknown[]) => listKeys(...args) }));

function detail(overrides: Partial<RequestDetail> = {}): RequestDetail {
  return {
    request_id: 'req_2',
    trace_id: 'tr_2',
    ts: '2026-05-31T10:00:00Z',
    key_prefix: 'helm_live_ab12',
    key_name: 'Production backend',
    session: { ref: 'sess_1', label: 'Support case', source: 'header' },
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
    request_meta: { requested_model: 'gpt-4o' },
    payload_summary: 'withheld',
    classifier_output: {
      task_type: 'coding',
      complexity: 'high',
      confidence: 0.91,
      decided_by: 'rules',
      rules_confidence: 0.91,
      matched_dimensions: [],
      constraints: {},
    },
    eval_triggered: false,
    eval_cache_hit: null,
    eval_model: null,
    eval_latency_ms: null,
    eval_fallback_reason: null,
    matched_policy: 'policy_x',
    policy_reason: null,
    lane_candidates: ['premium', 'balanced'],
    provider_attempts: [
      {
        model: 'claude-x',
        provider: 'anthropic',
        provider_model: 'claude-x',
        serving_account: { provider_id: 'anthropic', account: 'claude-team-a' },
        outcome: 'success',
        latency_ms: 340,
        error_detail: null,
      },
    ],
    response_meta: { model_alias: 'claude-x' },
    error: null,
    cost_breakdown: { routing_usd: 0, eval_usd: 0, completion_usd: 0.0103, total_usd: 0.0103 },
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

const captured = {
  captured: true,
  exact: true,
  request: { model: 'auto' },
  response: { ok: true },
};

function open(d: RequestDetail, payload: Record<string, unknown> = captured) {
  return render(DetailPage, {
    data: { detail: d, payload, requestId: d.request_id } as never,
  });
}

beforeEach(() => {
  listRequests.mockReset();
  listKeys.mockReset();
  listKeys.mockResolvedValue([]);
  vi.mocked(replaceState).mockReset();
  resetMockPage();
});

describe('conclusion bar', () => {
  it('states the outcome in one sentence with the key numbers beside it', () => {
    open(detail());
    expect(screen.getByTestId('conclusion-text')).toHaveTextContent(
      'Completed by claude-x · Lane premium',
    );
    expect(screen.getByTestId('conclusion-bar')).toHaveAttribute('data-tone', 'success');
    expect(screen.getByTestId('metric-duration')).toHaveTextContent('460ms');
    expect(screen.getByTestId('metric-first-token')).toHaveTextContent('460ms');
    expect(screen.getByTestId('metric-cost')).toHaveTextContent('$0.0103');
    expect(screen.getByTestId('metric-tokens')).toHaveTextContent('1.2K in · 340 out');
  });

  it('leads an ordinary success with the plain outcome and shows the stream caveat second, muted', () => {
    open(detail({ stream_outcome: null }));
    expect(screen.getByTestId('conclusion-text')).toHaveTextContent(
      'Completed by claude-x · Lane premium',
    );
    expect(screen.getByTestId('conclusion-text')).not.toHaveTextContent('stream completion');
    expect(screen.getByTestId('conclusion-note')).toHaveTextContent(
      'The request succeeded; stream completion was not recorded.',
    );
  });

  it('puts the failure reason first and counts the candidates that were tried', () => {
    open(
      detail({
        status: 'error',
        stream_outcome: null,
        final_model: null,
        error: {
          error_class: 'rate_limited',
          upstream_status: 429,
          message: 'usage cap reached',
          provider_raw: null,
        },
        provider_attempts: [
          {
            model: 'a',
            provider: 'p',
            provider_model: 'a',
            serving_account: null,
            outcome: 'rate_limited',
            latency_ms: 10,
            error_class: 'rate_limited',
            error_detail: null,
          },
        ],
      }),
      { captured: false },
    );
    const bar = screen.getByTestId('conclusion-bar');
    expect(bar).toHaveAttribute('data-tone', 'danger');
    expect(screen.getByTestId('conclusion-text')).toHaveTextContent(
      /usage cap reached · Tried 1 candidate$/,
    );
  });

  it('keeps copy and retry in the bar, and explains a disabled retry', () => {
    open(detail(), { captured: false });
    const bar = screen.getByTestId('conclusion-bar');
    expect(within(bar).getByTestId('copy-trace')).toBeInTheDocument();
    const retry = within(bar).getByTestId('retry-request');
    expect(retry).toBeDisabled();
    expect(retry.parentElement).toHaveAttribute(
      'aria-label',
      "No full request was saved, so it can't be retried exactly.",
    );
  });

  it('enables retry when the exact request was saved', () => {
    open(detail());
    expect(screen.getByTestId('retry-request')).not.toBeDisabled();
  });
});

describe('entity links', () => {
  it('links the key (resolved from the key list), lane, rule, session and account', async () => {
    listKeys.mockResolvedValue([
      { key_id: 'key_9', prefix: 'helm_live_ab12', name: 'Production backend' },
    ]);
    open(detail());
    await vi.waitFor(() =>
      expect(screen.getByTestId('link-key')).toHaveAttribute('href', '/keys/key_9'),
    );
    expect(screen.getByTestId('link-lane')).toHaveAttribute('href', '/lanes?lane=premium');
    expect(screen.getByTestId('link-rule')).toHaveAttribute('href', '/policies?rule=policy_x');
    expect(screen.getByTestId('link-session')).toHaveAttribute(
      'href',
      '/requests?session_ref=sess_1&range=all',
    );
    expect(screen.getByTestId('link-account')).toHaveAttribute(
      'href',
      `/providers/${encodeURIComponent('anthropic:claude-team-a')}`,
    );
  });

  it('shows the key as plain text when it cannot be matched to exactly one key', async () => {
    open(detail());
    await vi.waitFor(() => expect(listKeys).toHaveBeenCalled());
    expect(screen.getByTestId('link-key').tagName).toBe('SPAN');
  });

  it('also links the lanes and the matched rule inside the route timeline', () => {
    open(detail());
    const lanes = screen.getByTestId('chain-lanes');
    expect(within(lanes).getAllByRole('link')[0]).toHaveAttribute('href', '/lanes?lane=premium');
    expect(within(screen.getByTestId('chain-policy')).getByRole('link')).toHaveAttribute(
      'href',
      '/policies?rule=policy_x',
    );
  });
});

describe('content tabs', () => {
  it('opens on the conversation when a body was saved, else on the raw request', () => {
    const first = open(detail());
    expect(screen.getByTestId('request-view-chat')).toHaveAttribute('aria-selected', 'true');
    first.unmount();
    open(detail(), { captured: false });
    expect(screen.queryByTestId('request-view-chat')).not.toBeInTheDocument();
    expect(screen.getByTestId('tab-request')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('payload-summary')).toBeInTheDocument();
  });

  it('hides the upstream and images tabs when there is nothing to show', () => {
    open(detail(), { captured: true, exact: true, request: { model: 'auto' } });
    expect(screen.queryByTestId('tab-upstream')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tab-images')).not.toBeInTheDocument();
    expect(screen.getByTestId('tab-response')).toBeInTheDocument();
  });

  it('offers the upstream tab when an upstream body was saved', () => {
    open(detail(), {
      captured: true,
      exact: true,
      parts: { request: true, response: true, upstream_request: true },
    });
    expect(screen.getByTestId('tab-upstream')).toBeInTheDocument();
  });

  it('follows ?tab= in the address, and falls back to the default for a hidden tab', () => {
    setMockPage({ path: '/requests/req_2?tab=response' });
    const first = open(detail());
    expect(screen.getByTestId('tab-response')).toHaveAttribute('aria-selected', 'true');
    first.unmount();
    setMockPage({ path: '/requests/req_2?tab=upstream' });
    open(detail());
    expect(screen.getByTestId('request-view-chat')).toHaveAttribute('aria-selected', 'true');
  });

  it('writes the chosen tab into the address and keeps the other params', async () => {
    setMockPage({ path: '/requests/req_2?from=%2Frequests%3Fstatus%3Derror' });
    open(detail());
    await fireEvent.click(screen.getByTestId('tab-response'));
    expect(screen.getByTestId('tab-response')).toHaveAttribute('aria-selected', 'true');
    expect(replaceState).toHaveBeenLastCalledWith(
      '?from=%2Frequests%3Fstatus%3Derror&tab=response',
      {},
    );
    expect(screen.getByRole('tabpanel')).toHaveAttribute(
      'aria-labelledby',
      'request-detail-tab-response',
    );
  });

  it('keeps the chosen tab when SvelteKit re-emits the page with its old URL (shallow routing)', async () => {
    // replaceState() leaves page.url untouched, so the page store fires again with the
    // URL from before the click. That must not reset the tab to the default.
    setMockPage({ path: '/requests/req_2?from=%2Frequests' });
    open(detail());
    await fireEvent.click(screen.getByTestId('tab-response'));
    setMockPage({ path: '/requests/req_2?from=%2Frequests' });
    await tick();
    expect(screen.getByTestId('tab-response')).toHaveAttribute('aria-selected', 'true');
  });

  it('carries the chosen tab into the previous / next links', async () => {
    setMockPage({ path: `/requests/req_2?from=${encodeURIComponent('/requests?range=all')}` });
    listRequests.mockResolvedValue({
      items: [{ request_id: 'req_1' }, { request_id: 'req_2' }, { request_id: 'req_3' }],
      total: 3,
      page: 1,
      pageSize: 50,
    });
    open(detail());
    await fireEvent.click(screen.getByTestId('tab-response'));
    const next = await screen.findByTestId('next-request');
    expect(next.getAttribute('href')).toContain('tab=response');
  });
});

describe('two-column body', () => {
  it('goes two columns (5/12 summary, 7/12 route) from 56rem and three only from 140rem', () => {
    open(detail());
    const grid = screen.getByTestId('request-detail-grid');
    expect(grid.className).toContain('@min-[56rem]:grid-cols-[5fr_7fr]');
    expect(grid.className).toContain('@min-[140rem]:grid-cols-');
    expect(grid.className).not.toContain('@min-[80rem]');
  });

  it('packs the summary pairs with an auto-fit grid instead of fixed columns', () => {
    open(detail());
    const list = screen.getByTestId('request-summary-list');
    expect(list.className).toContain('grid-cols-[repeat(auto-fit,minmax(min(12rem,100%),1fr))]');
    expect(list.className).not.toMatch(/(^|\s)grid-cols-[23](\s|$)/);
  });

  it('shows the summary, one usage card with three parts, and the route timeline', () => {
    open(detail());
    expect(screen.getByTestId('request-summary')).toBeInTheDocument();
    const usage = screen.getByTestId('usage-summary');
    expect(within(usage).getByTestId('cost-breakdown')).toBeInTheDocument();
    expect(within(usage).getByTestId('token-usage')).toBeInTheDocument();
    expect(within(usage).getByTestId('throughput')).toBeInTheDocument();
    const route = screen.getByTestId('route-panel');
    for (const id of [
      'chain-classifier',
      'chain-eval',
      'chain-policy',
      'chain-lanes',
      'chain-attempts',
    ])
      expect(within(route).getByTestId(id)).toBeInTheDocument();
    // The outcome sentence lives in the bar, not repeated inside the route panel.
    expect(within(route).queryByRole('status')).toBeNull();
  });
});

describe('previous / next request', () => {
  const rows = (ids: string[]) => ({
    items: ids.map((request_id) => ({ request_id })),
    total: ids.length,
    page: 1,
    pageSize: 50,
  });

  it('is hidden when the page was not opened from a list', () => {
    open(detail());
    expect(screen.queryByTestId('request-neighbors')).not.toBeInTheDocument();
    expect(listRequests).not.toHaveBeenCalled();
  });

  it('reads the originating list with its filters and links the rows around this one', async () => {
    setMockPage({
      path: `/requests/req_2?from=${encodeURIComponent('/requests?status=error&range=all')}&tab=response`,
    });
    listRequests.mockResolvedValue(rows(['req_1', 'req_2', 'req_3']));
    open(detail());
    const prev = await screen.findByTestId('prev-request');
    expect(listRequests).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'error', page: 1, pageSize: 50 }),
    );
    expect(prev.getAttribute('href')).toBe(
      `/requests/req_1?from=${encodeURIComponent('/requests?status=error&range=all')}&tab=response`,
    );
    expect(screen.getByTestId('next-request').getAttribute('href')).toContain(
      '/requests/req_3?from=',
    );
  });

  it('is hidden when this request is not in the list', async () => {
    setMockPage({ path: `/requests/req_2?from=${encodeURIComponent('/requests')}` });
    listRequests.mockResolvedValue(rows(['req_8', 'req_9']));
    open(detail());
    await vi.waitFor(() => expect(listRequests).toHaveBeenCalled());
    expect(screen.queryByTestId('request-neighbors')).not.toBeInTheDocument();
  });
});
