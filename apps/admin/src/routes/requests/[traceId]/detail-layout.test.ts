import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { replaceState } from '$app/navigation';
import type { RequestDetail } from '$lib/api/requests.js';
import { reemitMockPage, resetMockPage, setMockPage } from '$lib/test/app-stores.mock';
import DetailPage from './+page.svelte';

// The request detail layout (one column, no page-level splits): hero band, route trail,
// details, cost and usage, content tabs, previous/next. The data clients are mocked;
// nothing here recomputes routing.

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
    key_id: null,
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

describe('hero band', () => {
  it('states the outcome in one sentence with the key numbers in a stat strip', () => {
    open(detail());
    expect(screen.getByTestId('conclusion-text')).toHaveTextContent(
      'Completed by claude-x · Lane premium',
    );
    expect(screen.getByTestId('conclusion-bar')).toHaveAttribute('data-tone', 'success');
    expect(screen.getByTestId('metric-duration')).toHaveTextContent('460ms');
    expect(screen.getByTestId('metric-first-token')).toHaveTextContent('460ms');
    expect(screen.getByTestId('metric-cost')).toHaveTextContent('$0.0103');
    expect(screen.getByTestId('metric-input')).toHaveTextContent('1.2K');
    expect(screen.getByTestId('metric-output')).toHaveTextContent('340');
    expect(screen.getByTestId('reasoning-effort')).toHaveTextContent('—');
    // 800 cached of 1200 input is known, so the strip says so.
    expect(screen.getByTestId('metric-cache-hit')).toHaveTextContent('67%');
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

  it('keeps copy next to the short request id, and retry in the page header', () => {
    open(detail(), { captured: false });
    const trace = screen.getByTestId('trace-id');
    expect(trace).toHaveAttribute('title', 'tr_2');
    expect(screen.getByTestId('copy-trace')).toBeInTheDocument();
    expect(within(screen.getByTestId('page-header')).getByTestId('retry-request')).toBeDisabled();
  });

  it('shows why Retry is unavailable as visible text next to it, not only a tooltip', () => {
    open(detail(), { captured: false });
    expect(screen.getByTestId('retry-request')).toBeDisabled();
    expect(screen.getByTestId('retry-reason')).toHaveTextContent(
      "No full request was saved, so it can't be retried exactly.",
    );
    expect(screen.getByTestId('retry-request')).toHaveAttribute('aria-describedby', 'retry-reason');
  });

  it('says so when the body was only rebuilt from the session', () => {
    open(detail(), { captured: true, exact: false, source: 'session', request: { model: 'x' } });
    expect(screen.getByTestId('retry-reason')).toHaveTextContent(
      "This request was rebuilt from the session, so it can't be retried exactly.",
    );
  });

  it('enables retry, with no reason text, when the exact request was saved', () => {
    open(detail());
    expect(screen.getByTestId('retry-request')).not.toBeDisabled();
    expect(screen.queryByTestId('retry-reason')).toBeNull();
  });
});

describe('entity links', () => {
  it('links the key (by its recorded id), lane, rule, session and account', () => {
    open(detail({ key_id: 'key_9' }));
    expect(screen.getByTestId('link-key')).toHaveAttribute('href', '/keys/key_9');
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

  it('links the recorded key id without downloading the key list', () => {
    // A second key with the same name and prefix must not matter: the id comes from the record.
    open(detail({ key_id: 'key_b' }));
    expect(screen.getByTestId('link-key')).toHaveAttribute('href', '/keys/key_b');
    expect(listKeys).not.toHaveBeenCalled();
  });

  it('shows the key as plain text when the request recorded no key id', () => {
    open(detail({ key_id: null }));
    expect(screen.getByTestId('link-key').tagName).toBe('SPAN');
    expect(listKeys).not.toHaveBeenCalled();
  });

  it('also links the lanes and the matched rule inside the route timeline', async () => {
    open(detail());
    // the step-by-step timeline is folded under the routing stage; a person opens it first
    await fireEvent.click(screen.getByTestId('stage-steps-toggle'));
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
    reemitMockPage();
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

describe('one column', () => {
  it('has no page-level split: sections stack in a fixed order', () => {
    open(detail());
    expect(screen.queryByTestId('request-detail-grid')).toBeNull();
    const page = screen.getByTestId('request-detail');
    expect(page.innerHTML).not.toMatch(/@min-\[(56|140)rem\]:/);
    expect(page.innerHTML).not.toMatch(/col-span-/);
    const order = ['route-panel', 'request-summary', 'usage-summary'].map((id) =>
      screen.getByTestId(id),
    );
    for (let i = 1; i < order.length; i++) {
      expect(
        order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    expect(screen.getByRole('tablist', { name: 'Request content' })).toBeInTheDocument();
  });

  it('hides nothing behind a bare <details>: the route, the account choice and the facts are open', () => {
    open(
      detail({
        serving_account: {
          provider_id: 'anthropic',
          account: 'claude-team-a',
          selection: {
            strategy: 'balanced',
            reason: 'lru',
            captured_at_ms: 1,
            omitted_candidates: 0,
            candidates: [],
          },
        },
      }),
    );
    expect(screen.getByTestId('request-detail').querySelector('details')).toBeNull();
    expect(screen.getByTestId('account-selection')).toBeInTheDocument();
  });

  it('lists the details as label / value facts, with each fact once (nothing the hero shows)', () => {
    open(detail());
    const facts = screen.getByTestId('request-summary');
    for (const label of ['Key', 'Upstream account', 'Lane', 'Routing rule', 'Session']) {
      expect(within(facts).getByText(label)).toBeInTheDocument();
    }
    for (const label of ['Provider', 'Requested model', 'Served model', 'Request body']) {
      expect(within(facts).getByText(label)).toBeInTheDocument();
    }
    for (const repeated of ['Latency', 'Reasoning effort', 'Status', 'Duration']) {
      expect(within(facts).queryByText(repeated)).toBeNull();
    }
    expect(within(facts).getAllByRole('link').length).toBeGreaterThanOrEqual(4);
    // The links come first.
    expect(facts.querySelector('dt')).toHaveTextContent('Key');
  });

  it('shows cost, the token breakdown and throughput once, without the hero numbers again', () => {
    open(detail());
    const usage = screen.getByTestId('usage-summary');
    expect(within(usage).getByTestId('cost-breakdown')).toBeInTheDocument();
    expect(within(usage).getByTestId('token-usage')).toBeInTheDocument();
    expect(within(usage).getByTestId('throughput')).toBeInTheDocument();
    expect(within(usage).queryByTestId('tokens-input')).toBeNull();
    expect(within(usage).getByTestId('tokens-cached')).toHaveTextContent('800');
  });

  it('splits cost and usage into two titled groups, with the total emphasised', () => {
    open(detail());
    const usage = screen.getByTestId('usage-summary');
    const headings = within(usage)
      .getAllByRole('heading', { level: 3 })
      .map((h) => h.textContent?.trim());
    expect(headings).toEqual(['Cost', 'Usage']);
    // The provider-reported caption is part of the Usage heading line, not a stray row.
    const usageHeading = within(usage).getByRole('heading', { level: 3, name: 'Usage' });
    expect(usageHeading.parentElement).toContainElement(
      within(usage).getByTestId('usage-measurement'),
    );
    expect(within(usage).getByTestId('cost-total').closest('[data-emphasis]')).toHaveAttribute(
      'data-emphasis',
      'true',
    );
    // Throughput belongs to the Usage group: it follows the token grid directly.
    const grids = [...usage.querySelectorAll('[data-ui=fact-grid]')].map((g) =>
      g.getAttribute('data-testid'),
    );
    expect(grids).toEqual(['cost-breakdown', 'token-usage', 'throughput']);
  });

  it('shows the session shortened with the whole id in its tooltip, and a model whole', () => {
    open(
      detail({
        session: {
          ref: 'ca41bc18-cf05-4e9b-bc9c-0123456789ab',
          label: 'ca41bc18-cf05-4e9b-bc9c-0123456789ab',
          source: 'header',
        },
        final_model: 'anthropic/claude-opus-5-5-20261101',
      }),
    );
    const link = screen.getByTestId('link-session');
    expect(link.textContent).toBe('ca41bc18-cf0…89ab');
    expect(link).toHaveAttribute('title', 'ca41bc18-cf05-4e9b-bc9c-0123456789ab');
    const facts = screen.getByTestId('request-summary');
    expect(within(facts).getByText(/claude-opus-5-5-20261101/).textContent).toBe(
      'anthropic/claude-opus-5-5-20261101',
    );
  });

  it('shows the route as the steps of one trail, with the outcome sentence only in the hero', () => {
    open(detail());
    const route = screen.getByTestId('route-panel');
    for (const id of [
      'chain-classifier',
      'chain-eval',
      'chain-policy',
      'chain-lanes',
      'chain-attempts',
    ])
      expect(within(route).getByTestId(id)).toBeInTheDocument();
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
