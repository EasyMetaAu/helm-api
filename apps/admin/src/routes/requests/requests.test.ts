import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { chooseValue, readOptions, shownLabel } from '$lib/test/select';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { goto } from '$app/navigation';
import type { ApiKeyView } from '$lib/api/keys.js';
import type { RequestDetail, RequestListItem } from '$lib/api/requests.js';
import { formatTimestamp } from '$lib/format.js';
import { DEFAULT_FILTERS, type RequestsFilters } from '$lib/requests-filters.js';
import DetailPage from './[traceId]/+page.svelte';
import { safeBackTo } from '$lib/nav.js';
import { load as loadDetail } from './[traceId]/+page.js';
import ListPage from './+page.svelte';
import { load as loadList } from './+page.js';

// The Debug UI is a READ-ONLY consumer of /admin/api/* — it renders the trail the
// backend recorded and re-computes nothing (docs/07, Principle 1). The list/detail
// clients are mocked; we assert docs/07 list/detail fields, the Principle 5 separation of
// classification-stage vs execution-stage fallback, and Principle 7 redaction.

const getRequest = vi.fn();
const getRequestPayload = vi.fn();
const getRequestPayloadMeta = vi.fn();
const getRequestPayloadPart = vi.fn();
const rebuildSessionTranscript = vi.fn();
const replayRequest = vi.fn();
const listRequests = vi.fn();
const listKeys = vi.fn();
vi.mock('$lib/api/requests.js', () => ({
  listRequests: (...args: unknown[]) => listRequests(...args),
  getRequest: (...args: unknown[]) => getRequest(...args),
  getRequestPayload: (...args: unknown[]) => getRequestPayload(...args),
  getRequestPayloadMeta: (...args: unknown[]) => getRequestPayloadMeta(...args),
  getRequestPayloadPart: (...args: unknown[]) => getRequestPayloadPart(...args),
  rebuildSessionTranscript: (...args: unknown[]) => rebuildSessionTranscript(...args),
  replayRequest: (...args: unknown[]) => replayRequest(...args),
}));
vi.mock('$lib/api/keys.js', () => ({
  listKeys: (...args: unknown[]) => listKeys(...args),
}));

function item(traceId: string, overrides: Partial<RequestListItem> = {}): RequestListItem {
  return {
    request_id: traceId,
    trace_id: traceId,
    ts: '2026-05-31T10:00:00Z',
    key_prefix: 'helm_live_ab12',
    key_name: null,
    session: null,
    requested_model: 'gpt-4o',
    requested_reasoning_effort: 'low',
    reasoning_effort: 'xhigh',
    task_type: 'coding',
    complexity: 'high',
    decided_by: 'rules',
    lane: 'premium',
    served_provider: 'anthropic',
    serving_account: { provider_id: 'anthropic', account: 'claude-team-a' },
    final_model: 'claude-x',
    fallback_count: 1,
    status: 'ok',
    stream_outcome: 'completed',
    latency_ms: 460,
    cost_usd: 0.0123,
    request_body_bytes: null,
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
    ...overrides,
  };
}

// Build the loader's page envelope (items + totals + filters). Defaults to a
// single unfiltered page so the common case stays terse.
function listData(
  items: RequestListItem[],
  over: {
    total?: number;
    page?: number;
    pageSize?: number;
    filters?: RequestsFilters;
    keys?: ApiKeyView[];
  } = {},
) {
  return {
    items,
    total: over.total ?? items.length,
    page: over.page ?? 1,
    pageSize: over.pageSize ?? 50,
    filters: over.filters ?? DEFAULT_FILTERS,
    keys: over.keys ?? [],
  };
}

function apiKey(keyId: string, overrides: Partial<ApiKeyView> = {}): ApiKeyView {
  return {
    key_id: keyId,
    prefix: `helm_live_${keyId}`,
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

function detail(overrides: Partial<RequestDetail> = {}): RequestDetail {
  return {
    request_id: 'req_1',
    trace_id: 'tr_1',
    ts: '2026-05-31T10:00:00Z',
    key_prefix: 'helm_live_ab12',
    key_name: 'Production backend',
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
    request_meta: { requested_model: 'gpt-4o' },
    payload_summary: 'payload withheld (redacted — only routing metadata is stored)',
    classifier_output: {
      task_type: 'coding',
      complexity: 'high',
      confidence: 0.91,
      decided_by: 'rules',
      rules_confidence: 0.91,
      matched_dimensions: ['has_code_fence'],
      constraints: { require_tools: true },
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
    cost_breakdown: {
      routing_usd: 0.0001,
      eval_usd: 0.0002,
      completion_usd: 0.01,
      total_usd: 0.0103,
    },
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

describe('requests list page', () => {
  it('renders every docs/07 list field per row and shows the key by prefix only', () => {
    render(ListPage, {
      data: listData([
        item('tr_a', { decided_by: 'rules' }),
        item('tr_b', {
          status: 'error',
          decided_by: 'default',
          error_class: 'all_providers_failed',
        }),
      ]),
    });
    const rows = screen.getAllByTestId('request-row');
    expect(rows).toHaveLength(2);
    const first = rows[0];
    expect(first).toHaveTextContent('helm_live_ab12'); // key prefix
    expect(first).toHaveTextContent('gpt-4o'); // requested_model
    expect(first).toHaveTextContent('Coding'); // task_type
    expect(first).toHaveTextContent('high'); // complexity
    expect(first).toHaveTextContent('rules'); // decided_by
    expect(within(first).getByTestId('reasoning-effort')).toHaveTextContent('Extra high');
    expect(first).toHaveTextContent('premium'); // lane
    expect(within(first).getByTestId('cell-serving')).toHaveTextContent('anthropic'); // provider
    expect(within(first).getByTestId('cell-serving')).toHaveTextContent('claude-team-a'); // subscription account
    expect(first).toHaveTextContent('claude-x'); // final_model
    expect(first).toHaveTextContent('460'); // latency_ms
    expect(within(first).getByTestId('cell-tps')).toHaveTextContent('200 tok/s'); // true TPS
    expect(first).toHaveTextContent(/0\.0123|0\.012/); // cost
    expect(within(first).getByTestId('cell-serving')).toHaveTextContent('exec +1'); // fallback_count
    // The error row surfaces error_class as a human label (raw code in the title attr).
    expect(rows[1]).toHaveTextContent('All providers failed');
    // No plaintext-like long secret anywhere.
    expect(document.body.textContent ?? '').not.toMatch(/helm_live_[A-Za-z0-9]{16,}/);
  });

  it('shows the key NAME when set (prefix as a subtitle), and the bare prefix when unnamed', () => {
    render(ListPage, {
      data: listData([
        item('tr_named', { key_name: 'Production backend' }),
        item('tr_unnamed', { key_name: null }),
      ]),
    });
    const rows = screen.getAllByTestId('request-row');
    // Named key: the recognizable name shows, with the prefix still present for traceability.
    expect(rows[0]).toHaveTextContent('Production backend');
    expect(rows[0]).toHaveTextContent('helm_live_ab12');
    // Unnamed key: only the prefix (no stray name).
    expect(rows[1]).toHaveTextContent('helm_live_ab12');
    expect(rows[1]).not.toHaveTextContent('Production backend');
  });

  it('labels the decision layer distinctly for rules / eval / default', () => {
    render(ListPage, {
      data: listData([
        item('tr_r', { decided_by: 'rules' }),
        item('tr_e', { decided_by: 'eval' }),
        item('tr_d', { decided_by: 'default' }),
      ]),
    });
    const rows = screen.getAllByTestId('request-row');
    expect(within(rows[0]).getByTestId('decided-by')).toHaveTextContent('rules');
    expect(within(rows[1]).getByTestId('decided-by')).toHaveTextContent('eval');
    expect(within(rows[2]).getByTestId('decided-by')).toHaveTextContent('default');
  });

  it('links each row to its detail route, carrying the current list URL as `from`', () => {
    render(ListPage, { data: listData([item('tr_link')]) });
    const link = screen.getByTestId('request-row').querySelector('a');
    // Default (clean) list URL → from is the bare /requests, so Back returns here.
    expect(link).toHaveAttribute('href', '/requests/tr_link?from=%2Frequests');
  });

  it('carries the active filters into the detail `from` so Back restores them', () => {
    render(ListPage, {
      data: listData([item('tr_link')], {
        filters: { range: 'all', status: 'error', page: 2, pageSize: 50 },
      }),
    });
    const link = screen.getByTestId('request-row').querySelector('a');
    expect(link).toHaveAttribute(
      'href',
      `/requests/tr_link?from=${encodeURIComponent('/requests?range=all&status=error&page=2')}`,
    );
  });

  it('groups high-signal request fields into semantic cells, with the request ID on the time link', () => {
    render(ListPage, {
      data: listData([
        item('tr_first', {
          ts: '2026-05-31T10:00:00Z',
          session: { ref: 'session_abc', label: 'Support case 42', source: 'header' },
        }),
      ]),
    });
    const cells = screen.getByTestId('request-row').querySelectorAll('td');
    expect(cells[0]).toHaveTextContent(formatTimestamp('2026-05-31T10:00:00Z', 'en')); // time first
    expect(cells[1]).toHaveTextContent('ok'); // result before diagnostics
    expect(cells[2]).toHaveTextContent('helm_live_ab12'); // key
    expect(cells[2]).toHaveTextContent('Support case 42'); // session label (under the key)
    expect(cells[2]).toHaveTextContent('session_abc'); // session ref
    expect(cells[3]).toHaveTextContent('claude-x'); // served model
    expect(cells[3]).toHaveTextContent('requested: gpt-4o'); // requested model drift
    expect(cells[3]).toHaveTextContent('anthropic'); // concrete provider (under the model)
    expect(cells[3]).toHaveTextContent('claude-team-a'); // concrete subscription account
    expect(cells[3]).toHaveTextContent('exec +1'); // execution fallback count
    expect(cells[4]).toHaveTextContent('premium'); // routing lane
    expect(cells[4]).toHaveTextContent('Coding'); // classifier task
    expect(cells[4]).toHaveTextContent('high'); // classifier complexity
    // The request id is still one hover/click away on the time link.
    expect(cells[0].querySelector('a')).toHaveAttribute('title', 'tr_first');
    // The trailing "view" link is gone — the whole row is the link now.
    expect(screen.queryByText('view')).not.toBeInTheDocument();
  });

  it('navigates to the detail page when the row itself is clicked', async () => {
    vi.mocked(goto).mockClear();
    render(ListPage, { data: listData([item('tr_go')]) });
    await fireEvent.click(screen.getByTestId('request-row'));
    expect(goto).toHaveBeenCalledWith('/requests/tr_go?from=%2Frequests');
  });

  it('clicking a row key scopes the list to that key (key_id filter)', async () => {
    vi.mocked(goto).mockClear();
    render(ListPage, { data: listData([item('tr_k', { key_id: 'k_42' })]) });
    // The key cell is a filter button (so the row click does NOT open the detail).
    await fireEvent.click(screen.getByTestId('key-filter'));
    expect(goto).toHaveBeenCalledWith('?key_id=k_42', expect.anything());
  });

  it('lists API keys in the primary filter and filters by the selected key_id', async () => {
    vi.mocked(goto).mockClear();
    render(ListPage, {
      data: listData([item('tr_k')], {
        keys: [
          apiKey('k_42', { name: 'Prod', prefix: 'helm_live_prod' }),
          apiKey('k_old', { prefix: 'helm_live_old', disabled: true }),
        ],
      }),
    });
    const select = screen.getByTestId('filter-key');
    const options = await readOptions(select);
    expect(options.map((o) => o.label)).toEqual(
      expect.arrayContaining([
        'Prod / helm_live_prod',
        expect.stringMatching(/helm_live_old.*revoked/i),
      ]),
    );

    await chooseValue(select, 'k_42');
    expect(goto).toHaveBeenCalledWith('?key_id=k_42', expect.anything());
  });

  it('preselects the active API key filter and clears it from the dropdown', async () => {
    vi.mocked(goto).mockClear();
    render(ListPage, {
      data: listData([item('tr_k', { key_name: 'Prod', key_id: 'k_42' })], {
        filters: { ...DEFAULT_FILTERS, keyId: 'k_42' },
        keys: [apiKey('k_42', { name: 'Prod', prefix: 'helm_live_prod' })],
      }),
    });
    const select = screen.getByTestId('filter-key');
    expect(shownLabel(select)).toContain('Prod');
    await chooseValue(select, '');
    expect(goto).toHaveBeenCalledWith('?', expect.anything());
  });

  it('submits a partial requested-model / lane search via the existing model query param', async () => {
    vi.mocked(goto).mockClear();
    render(ListPage, { data: listData([item('tr_a')]) });
    await fireEvent.input(screen.getByTestId('filter-model'), { target: { value: 'gpt-5' } });
    await fireEvent.submit(screen.getByTestId('filter-model').closest('form') as HTMLFormElement);
    expect(goto).toHaveBeenCalledWith('?model=gpt-5', expect.anything());
  });

  it('submits the session filter as session_ref', async () => {
    vi.mocked(goto).mockClear();
    render(ListPage, { data: listData([item('tr_session')]) });
    await fireEvent.input(screen.getByTestId('filter-session'), {
      target: { value: 'session_abc' },
    });
    await fireEvent.submit(screen.getByTestId('filter-session').closest('form') as HTMLFormElement);
    expect(goto).toHaveBeenCalledWith('?session_ref=session_abc', expect.anything());
  });

  it('filters a clicked Session across the full retention window and exposes a clear chip', async () => {
    vi.mocked(goto).mockClear();
    const initial = render(ListPage, {
      data: listData([
        item('tr_session', {
          session: { ref: 'session_abc', label: 'Support case 42', source: 'x-thread-id' },
        }),
      ]),
    });
    await fireEvent.click(screen.getByTestId('session-filter'));
    expect(goto).toHaveBeenCalledWith('?range=all&session_ref=session_abc', expect.anything());
    initial.unmount();

    vi.mocked(goto).mockClear();
    const active = render(ListPage, {
      data: listData([item('tr_session')], {
        filters: { ...DEFAULT_FILTERS, range: 'all', sessionRef: 'session_abc' },
      }),
    });
    expect(screen.getByTestId('session-filter-chip')).toHaveTextContent('session_abc');
    await fireEvent.click(screen.getByTestId('session-filter-clear'));
    expect(goto).toHaveBeenCalledWith('?range=all', expect.anything());
    active.unmount();
  });

  it('shows and clears legacy exact lane filters without hiding the active scope', async () => {
    vi.mocked(goto).mockClear();
    render(ListPage, {
      data: listData([item('tr_lane')], {
        filters: { ...DEFAULT_FILTERS, lane: 'premium' },
      }),
    });
    expect(screen.getByTestId('lane-filter-chip')).toHaveTextContent('premium');
    await fireEvent.click(screen.getByTestId('lane-filter-clear'));
    expect(goto).toHaveBeenCalledWith('?', expect.anything());
  });

  it('shows an empty state when there are no requests', () => {
    render(ListPage, { data: listData([], { total: 0 }) });
    expect(screen.getByTestId('requests-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('request-row')).not.toBeInTheDocument();
  });

  it('renders the pager status (page X of Y · N requests) from the totals', () => {
    render(ListPage, { data: listData([item('tr_a')], { total: 120, page: 2, pageSize: 50 }) });
    const status = screen.getByTestId('pager-status');
    expect(status).toHaveTextContent('2'); // current page
    expect(status).toHaveTextContent('3'); // ceil(120/50) = 3 pages
    expect(status).toHaveTextContent('120'); // total
  });

  it('disables Previous on page 1 and Next on the last page', () => {
    const { unmount } = render(ListPage, {
      data: listData([item('tr_a')], { total: 120, page: 1, pageSize: 50 }),
    });
    expect(screen.getByTestId('pager-prev')).toBeDisabled();
    expect(screen.getByTestId('pager-next')).not.toBeDisabled();
    unmount();
    render(ListPage, { data: listData([item('tr_a')], { total: 120, page: 3, pageSize: 50 }) });
    expect(screen.getByTestId('pager-next')).toBeDisabled();
    expect(screen.getByTestId('pager-prev')).not.toBeDisabled();
  });

  it('paging Next navigates with the page in the querystring', async () => {
    vi.mocked(goto).mockClear();
    render(ListPage, { data: listData([item('tr_a')], { total: 120, page: 1, pageSize: 50 }) });
    await fireEvent.click(screen.getByTestId('pager-next'));
    expect(goto).toHaveBeenCalledWith('?page=2', expect.anything());
  });

  it('renders numbered page links with the current page marked, others as hrefs', () => {
    // total 1000 / 50 = 20 pages, current 10 → 1 … 9 [10] 11 … 20
    render(ListPage, { data: listData([item('tr_a')], { total: 1000, page: 10, pageSize: 50 }) });
    const current = screen.getByTestId('pager-page-current');
    expect(current).toHaveTextContent('10');
    expect(current.getAttribute('aria-current')).toBe('page');

    // Other numbers are real <a> links carrying the target page (page 1 → clean '?').
    const links = screen.getAllByTestId('pager-page');
    const hrefs = links.map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('?'); // page 1 omits the param
    expect(hrefs).toContain('?page=11');
    expect(hrefs).toContain('?page=20'); // last page always shown
  });

  it('changing rows-per-page navigates with pageSize (and resets to page 1)', async () => {
    vi.mocked(goto).mockClear();
    render(ListPage, { data: listData([item('tr_a')], { total: 1000, page: 5, pageSize: 50 }) });
    await chooseValue(screen.getByTestId('pager-page-size'), '100');
    expect(goto).toHaveBeenCalledWith('?pageSize=100', expect.anything());
  });

  it('changing a filter navigates with the filter in the querystring (resets to page 1)', async () => {
    vi.mocked(goto).mockClear();
    render(ListPage, { data: listData([item('tr_a')], { total: 120, page: 2, pageSize: 50 }) });
    await chooseValue(screen.getByTestId('filter-status'), 'error');
    expect(goto).toHaveBeenCalledWith('?status=error', expect.anything());
  });

  it('Reset clears the querystring back to defaults', async () => {
    vi.mocked(goto).mockClear();
    render(ListPage, {
      data: listData([item('tr_a')], {
        filters: { range: '7d', status: 'error', page: 1, pageSize: 50 },
      }),
    });
    await fireEvent.click(screen.getByTestId('filter-reset'));
    expect(goto).toHaveBeenCalledWith('?', expect.anything());
  });
});

describe('requests detail page', () => {
  beforeEach(() => {
    getRequest.mockReset();
    getRequestPayload.mockReset();
    getRequestPayloadMeta.mockReset();
    getRequestPayloadPart.mockReset();
    replayRequest.mockReset();
  });

  it('leaves the way back to the header breadcrumb (no in-page back link)', () => {
    // The parent crumb ("Requests ›") is rendered by the shell from the loader's backTo,
    // with the same ?from= destination — see layout-sidebar.test.ts and lib/shell.test.ts.
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: { captured: false },
        requestId: 'tr_1',
        backTo: '/requests?status=error&page=2',
      },
    });
    expect(screen.queryByTestId('back-to-requests')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Request trail' })).toBeInTheDocument();
  });

  it('uses request_id for Replay while keeping the client trace visible and copyable', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    replayRequest.mockResolvedValue({ trace_id: 'req_replay_new' });
    render(DetailPage, {
      data: {
        detail: detail({ request_id: 'req_internal_1', trace_id: 'client_shared_trace' }),
        payload: {
          captured: true,
          exact: true,
          request: { model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] },
        },
        requestId: 'req_internal_1',
      },
    });

    expect(screen.getByText('client_shared_trace')).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId('copy-trace'));
    expect(writeText).toHaveBeenCalledWith('client_shared_trace');
    await fireEvent.click(screen.getByTestId('retry-request'));
    await fireEvent.click(screen.getByTestId('retry-send'));
    await vi.waitFor(() =>
      expect(replayRequest).toHaveBeenCalledWith(
        'req_internal_1',
        expect.any(Object),
        expect.any(AbortSignal),
      ),
    );
  });

  it('renders the decision chain, cost breakdown (incl. eval) and a not-recorded notice when capture is off', () => {
    render(DetailPage, {
      data: { detail: detail(), payload: { captured: false }, requestId: 'tr_1' },
    });
    // Decision chain present.
    expect(screen.getByTestId('chain-classifier')).toBeInTheDocument();
    expect(screen.getByTestId('chain-lanes')).toBeInTheDocument();
    expect(screen.getByTestId('chain-attempts')).toBeInTheDocument();
    // Cost breakdown shows all four parts, including eval self-cost.
    const cost = screen.getByTestId('cost-breakdown');
    expect(within(cost).getByTestId('cost-routing')).toBeInTheDocument();
    expect(within(cost).getByTestId('cost-eval')).toBeInTheDocument();
    expect(within(cost).getByTestId('cost-completion')).toBeInTheDocument();
    expect(within(cost).getByTestId('cost-total')).toBeInTheDocument();
    // Capture was off → a clear not-recorded notice instead of the full body.
    expect(screen.getByTestId('payload-summary')).toHaveTextContent(/not recorded/i);
  });

  it('shows the upstream API key name and suffix instead of the routing identity', () => {
    render(DetailPage, {
      data: {
        detail: detail({
          serving_account: {
            provider_id: 'openai',
            account: 'opaque-key@generation',
            kind: 'api_key',
            label: 'OpenAI work · ••••1234',
          },
        }),
        payload: { captured: false },
        requestId: 'tr_1',
      },
    });
    const summary = screen.getByTestId('request-summary');
    expect(summary).toHaveTextContent('Upstream API key');
    expect(summary).toHaveTextContent('OpenAI work · ••••1234');
    expect(summary).not.toHaveTextContent('opaque-key@generation');
    expect(summary).not.toHaveTextContent('Subscription account');
  });

  it('renders a Request summary card with identity, routing, latency, and request body size', () => {
    render(DetailPage, {
      data: {
        detail: detail({ latency_ms: 6911, request_body_bytes: 1_572_864 }),
        payload: { captured: false },
        requestId: 'tr_1',
      },
    });
    const summary = screen.getByTestId('request-summary');
    expect(summary).toHaveTextContent('Production backend'); // key name
    expect(summary).toHaveTextContent('helm_live_ab12'); // key prefix (traceability)
    expect(summary).toHaveTextContent('anthropic'); // concrete provider
    expect(summary).toHaveTextContent('claude-team-a'); // concrete subscription account
    expect(summary).toHaveTextContent('gpt-4o'); // requested model
    expect(summary).toHaveTextContent('claude-x'); // served model
    expect(summary).toHaveTextContent('premium'); // lane
    expect(summary).toHaveTextContent('6.9s'); // total latency
    expect(within(summary).getByText('Request body')).toBeInTheDocument();
    expect(within(summary).getByTestId('request-body-size')).toHaveTextContent('1.5 MB');
  });

  it('shows a partial stream status and approximate cost/usage provenance on detail', () => {
    render(DetailPage, {
      data: {
        detail: detail({
          status: 'error',
          stream_outcome: 'client_aborted',
          usage: { ...detail().usage, measurement: 'estimated_partial' },
        }),
        payload: { captured: false },
        requestId: 'tr_partial',
      },
    });

    expect(screen.getByTestId('request-summary')).toHaveTextContent(/partial/i);
    expect(screen.getByTestId('cost-completion')).toHaveTextContent('≈$0.01');
    expect(screen.getAllByTestId('usage-measurement').at(-1)).toHaveTextContent(/estimated/i);
  });

  it('falls back to the prefix (and "—") in the summary for an unnamed/legacy record', () => {
    render(DetailPage, {
      data: {
        detail: detail({ key_name: null, key_prefix: null, final_model: null, latency_ms: null }),
        payload: { captured: false },
        requestId: 'tr_1',
      },
    });
    const summary = screen.getByTestId('request-summary');
    // No key name and no prefix → the key cell degrades to the em-dash, never blank
    // and never a fabricated value (Principle 7).
    expect(summary).toHaveTextContent('—');
    expect(summary).not.toHaveTextContent('Production backend');
    expect(within(summary).getByTestId('request-body-size')).toHaveTextContent('—');
  });

  it('renders the throughput card: true TPS, time-to-first-token, and the generation window', () => {
    render(DetailPage, {
      data: {
        detail: detail({ ttfb_ms: 11_626, generation_ms: 90_000 }),
        payload: { captured: false },
        requestId: 'tr_1',
      },
    });
    const tp = screen.getByTestId('throughput');
    expect(within(tp).getByTestId('tps')).toHaveTextContent('200 tok/s');
    expect(within(tp).getByTestId('ttfb')).toHaveTextContent('11.6s');
    expect(within(tp).getByTestId('generation-ms')).toHaveTextContent('1.5min');
  });

  it('renders the throughput card as not-measured for a non-streaming request', () => {
    render(DetailPage, {
      data: {
        detail: detail({ tps: null, generation_ms: null, ttfb_ms: null }),
        payload: { captured: false },
        requestId: 'tr_1',
      },
    });
    const tp = screen.getByTestId('throughput');
    expect(within(tp).getByTestId('tps')).toHaveTextContent('—');
    expect(within(tp).getByTestId('ttfb')).toHaveTextContent('—');
    expect(within(tp).getByTestId('generation-ms')).toHaveTextContent('—');
  });

  it('renders the full captured request and response bodies when capture is on', async () => {
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: { captured: true, request: { model: 'auto' }, response: { ok: true } },
        requestId: 'tr_1',
      },
    });
    // The content tabs default to the Conversation; the raw request and the response each
    // have their own tab. Open them to assert the verbatim bodies.
    await fireEvent.click(screen.getByTestId('request-view-raw'));
    expect(screen.getByTestId('request-body')).toHaveTextContent(/"model": "auto"/);
    await fireEvent.click(screen.getByTestId('tab-response'));
    expect(screen.getByTestId('response-body')).toHaveTextContent(/"ok": true/);
  });

  it('loads captured bodies lazily from the payload part API', async () => {
    getRequestPayloadPart.mockResolvedValueOnce({
      captured: true,
      part: 'request',
      value: { model: 'auto' },
      created_at: 1234,
    });
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: true,
          parts: { request: true, response: false, upstream_request: false },
          created_at: 1234,
        },
        requestId: 'tr_lazy',
      },
    });

    expect(getRequestPayloadPart).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByTestId('request-view-raw'));
    expect(screen.queryByTestId('request-body')).not.toBeInTheDocument();
    await fireEvent.click(screen.getByTestId('load-request-body'));

    expect(await screen.findByTestId('request-body')).toHaveTextContent(/"model": "auto"/);
    expect(getRequestPayloadPart).toHaveBeenCalledWith('tr_lazy', 'request');
  });

  it('rebuilds a too-large transcript without duplicating the Session timeline', async () => {
    rebuildSessionTranscript.mockResolvedValueOnce({
      request: { model: 'auto', messages: [{ role: 'user', content: 'question' }] },
      response: { ok: true },
      timeline: [
        {
          recorded_at: '2026-08-10T01:00:00.000Z',
          sequence: 1,
          request: [{ role: 'user', content: 'question' }],
          response: { ok: true },
        },
      ],
    });
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: false,
          reason: 'session_recovery_limited',
          browser_recoverable: true,
        },
        requestId: 'tr_big',
      },
    });

    // Not loaded up front — the rebuild button is present, while body controls stay lazy.
    expect(rebuildSessionTranscript).not.toHaveBeenCalled();
    expect(screen.queryByTestId('request-view-raw')).not.toBeInTheDocument();
    await fireEvent.click(screen.getByTestId('load-transcript'));
    expect(rebuildSessionTranscript).toHaveBeenCalledWith('tr_big');

    // Client rebuilding changes only where the body came from. The normal Conversation
    // and Raw lenses must remain identical to server-side Session recovery.
    expect(await screen.findByTestId('conversation')).toHaveTextContent('question');
    await fireEvent.click(screen.getByTestId('request-view-raw'));
    expect(screen.getByTestId('request-body')).toHaveTextContent(/"model": "auto"/);
    await fireEvent.click(screen.getByTestId('tab-response'));
    expect(screen.getByTestId('response-body')).toHaveTextContent(/"ok": true/);
    expect(screen.queryByTestId('session-timeline')).not.toBeInTheDocument();
  });

  // A 1×1 PNG (bare base64) — the form a generated/input image takes inside a body.
  const PNG_B64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

  it('surfaces a generated response image in the Images tab (Response group only)', async () => {
    // The exact Gemini image-gen shape: image buried at
    // candidates[0].content.parts[0].inlineData.data. The overview makes it visible
    // without expanding the JSON tree. Request is text-only → no Request group.
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: true,
          request: { contents: [{ role: 'user', parts: [{ text: 'draw a strawberry' }] }] },
          response: {
            candidates: [
              { content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG_B64 } }] } },
            ],
          },
        },
        requestId: 'tr_img',
      },
    });
    await fireEvent.click(screen.getByTestId('tab-images'));
    const overview = screen.getByTestId('media-overview');
    const groups = within(overview).getAllByTestId('media-group');
    expect(groups).toHaveLength(1);
    expect(groups[0]).toHaveTextContent('Response');
    const img = within(groups[0]).getByRole('img') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(`data:image/png;base64,${PNG_B64}`);
  });

  it('groups SENT and RECEIVED images separately (Request input image + Response image)', async () => {
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: true,
          // Anthropic vision input shape: messages[].content[].source.data (base64).
          request: {
            messages: [
              {
                role: 'user',
                content: [
                  {
                    type: 'image',
                    source: { type: 'base64', media_type: 'image/png', data: PNG_B64 },
                  },
                ],
              },
            ],
          },
          response: {
            candidates: [
              { content: { parts: [{ inlineData: { mimeType: 'image/png', data: PNG_B64 } }] } },
            ],
          },
        },
        requestId: 'tr_both',
      },
    });
    await fireEvent.click(screen.getByTestId('tab-images'));
    const groups = within(screen.getByTestId('media-overview')).getAllByTestId('media-group');
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveTextContent('Request');
    expect(groups[1]).toHaveTextContent('Response');
  });

  it('hides the Images tab entirely when no body carries an image', () => {
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: { captured: true, request: { model: 'auto' }, response: { ok: true } },
        requestId: 'tr_noimg',
      },
    });
    expect(screen.queryByTestId('tab-images')).not.toBeInTheDocument();
    expect(screen.queryByTestId('media-overview')).not.toBeInTheDocument();
  });

  it('enables Retry for exact captured protocol bodies and disables it when nothing was captured', () => {
    // Responses (input[]) and Gemini (contents[]) bodies have NO `messages` array —
    // the old gate wrongly disabled Retry for them. The server now recovers the
    // protocol and re-issues natively, so the button is enabled whenever a body was
    // captured (regression: the GPT/Codex requests that were stuck disabled).
    const responses = render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: true,
          exact: true,
          request: { model: 'gpt-5.5', input: 'hi' },
          response: {},
        },
        requestId: 'tr_resp',
      },
    });
    expect(screen.getByTestId('retry-request')).not.toBeDisabled();
    responses.unmount();

    const gemini = render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: true,
          exact: true,
          request: { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] },
          response: {},
        },
        requestId: 'tr_gem',
      },
    });
    expect(screen.getByTestId('retry-request')).not.toBeDisabled();
    gemini.unmount();

    // Capture off → no body to re-issue → the button stays disabled.
    render(DetailPage, {
      data: { detail: detail(), payload: { captured: false }, requestId: 'tr_off' },
    });
    expect(screen.getByTestId('retry-request')).toBeDisabled();
  });

  it('marks a session-recovered request as non-exact and keeps Retry disabled', () => {
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: true,
          source: 'session',
          exact: false,
          fidelity: 'semantic',
          request: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] },
          response: null,
          upstream_request: null,
        },
        requestId: 'tr_session',
      },
    });

    expect(screen.getByTestId('session-recovery-warning')).toBeInTheDocument();
    expect(screen.getByTestId('retry-request')).toBeDisabled();
  });

  it('offers a client-side transcript rebuild when Session recovery exceeds the server limit', () => {
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: false,
          source: 'unavailable',
          reason: 'session_recovery_limited',
          browser_recoverable: true,
        },
        requestId: 'tr_session_limited',
      },
    });

    expect(screen.getByTestId('payload-summary')).toHaveTextContent(
      'The session transcript is too large to rebuild on the server.',
    );
    // The server-side payload-part buttons stay absent (nothing captured); the
    // client-side transcript rebuild button is offered instead.
    expect(screen.queryByTestId('load-conversation')).not.toBeInTheDocument();
    expect(screen.queryByTestId('load-request-body')).not.toBeInTheDocument();
    expect(screen.getByTestId('load-transcript')).toBeInTheDocument();
  });

  it('hides transcript loading when the browser cannot safely page the recorded Session', () => {
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: false,
          source: 'unavailable',
          reason: 'session_recovery_limited',
          browser_recoverable: false,
        },
        requestId: 'tr_session_browser_limited',
      },
    });

    expect(screen.getByTestId('payload-summary')).toHaveTextContent(
      'The session transcript is too large to rebuild on the server.',
    );
    expect(screen.queryByTestId('load-transcript')).not.toBeInTheDocument();
  });

  it('hides transcript loading when the recorded Session is unavailable', () => {
    render(DetailPage, {
      data: {
        detail: detail(),
        payload: {
          captured: false,
          source: 'unavailable',
          reason: 'session_unavailable',
        },
        requestId: 'tr_session_unavailable',
      },
    });

    expect(screen.getByTestId('payload-summary')).toHaveTextContent(
      'The session transcript is unavailable or has been cleaned up.',
    );
    expect(screen.queryByTestId('load-transcript')).not.toBeInTheDocument();
  });

  it('surfaces a structured error with class, status, redacted message and redacted provider_raw', async () => {
    render(DetailPage, {
      data: {
        detail: detail({
          status_is_error_marker: undefined,
          error: {
            error_class: 'all_providers_failed',
            upstream_status: 502,
            message: 'all providers failed',
            provider_raw: null,
          },
        } as Partial<RequestDetail>),
        payload: { captured: false },
        requestId: 'tr_err',
      },
    });
    await fireEvent.click(screen.getByTestId('tab-response'));
    const err = screen.getByTestId('request-error');
    expect(err).toHaveTextContent('All providers failed');
    expect(err).toHaveTextContent('502');
    expect(err).toHaveTextContent(/all providers failed/);
    // trace_id is copyable.
    expect(screen.getByTestId('copy-trace')).toBeInTheDocument();
  });

  it('shows an in-stream failure without inventing HTTP 0 or claiming every attempt failed', async () => {
    render(DetailPage, {
      data: {
        detail: detail({
          error: {
            error_class: 'upstream_error',
            upstream_status: null,
            message: 'The prompt is invalid.',
            provider_raw: { error: { code: 'invalid_prompt' } },
          },
        }),
        payload: { captured: false },
        requestId: 'tr_stream_err',
      },
    });

    await fireEvent.click(screen.getByTestId('tab-response'));
    const err = screen.getByTestId('request-error');
    expect(err).toHaveTextContent('The prompt is invalid.');
    expect(err).toHaveTextContent('Provider HTTP status: —');
    expect(err).not.toHaveTextContent('Provider HTTP status: 0');
    expect(err).not.toHaveTextContent('all attempts');
  });

  it('shows reasoning effort metadata when full payload capture is off', () => {
    render(DetailPage, {
      data: {
        detail: detail({
          reasoning_effort: 'xhigh',
          request_meta: {
            requested_model: 'gpt-4o',
            reasoning_effort: 'xhigh',
            policy_reason: null,
          },
        }),
        payload: { captured: false },
        requestId: 'tr_reasoning',
      },
    });

    expect(screen.getByText('Reasoning effort')).toBeInTheDocument();
    expect(screen.getByTestId('reasoning-effort')).toHaveTextContent('Extra high');
    expect(screen.getByTestId('payload-summary')).toBeInTheDocument();
  });

  it('shows a friendly error state when the trace cannot be loaded (no white screen)', () => {
    render(DetailPage, {
      data: {
        detail: null,
        payload: { captured: false },
        requestId: 'missing',
        loadError: 'not found',
      },
    });
    expect(screen.getByTestId('detail-error')).toBeInTheDocument();
  });
});

describe('requests list loader', () => {
  async function runListLoad(
    search = '',
  ): Promise<Exclude<Awaited<ReturnType<typeof loadList>>, void>> {
    const event = {
      url: new URL(`http://localhost/requests${search}`),
    } as unknown as Parameters<typeof loadList>[0];
    return (await loadList(event)) as Exclude<Awaited<ReturnType<typeof loadList>>, void>;
  }

  beforeEach(() => {
    listRequests.mockReset();
    listKeys.mockReset();
    listRequests.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50 });
    listKeys.mockResolvedValue([apiKey('k_42', { name: 'Prod', prefix: 'helm_live_prod' })]);
  });

  it('loads requests and redacted API key choices for the filter dropdown', async () => {
    const data = await runListLoad('?key_id=k_42&model=gpt&page=2');
    expect(listRequests).toHaveBeenCalledWith(
      expect.objectContaining({ keyId: 'k_42', model: 'gpt', page: 2 }),
    );
    expect(listKeys).toHaveBeenCalled();
    expect((data.keys as ApiKeyView[]).map((key) => key.key_id)).toEqual(['k_42']);
    expect(data.filters.keyId).toBe('k_42');
  });

  it('keeps the request list usable when the key-choice fetch fails', async () => {
    listKeys.mockRejectedValue(new Error('keys timeout'));
    const data = await runListLoad('?model=claude');
    expect(data.keys).toEqual([]);
    expect(data.filters.model).toBe('claude');
  });
});

describe('requests detail loader (payload fails open, detail is fatal)', () => {
  // The loader only reads params.traceId + url.searchParams — a minimal stub is enough.
  // `PageLoad` widens the return to `void | …`; narrow it back to the real object shape.
  async function runLoad(
    traceId: string,
  ): Promise<Exclude<Awaited<ReturnType<typeof loadDetail>>, void>> {
    const event = {
      params: { traceId },
      url: new URL(`http://localhost/requests/${traceId}`),
    } as unknown as Parameters<typeof loadDetail>[0];
    return (await loadDetail(event)) as Exclude<Awaited<ReturnType<typeof loadDetail>>, void>;
  }

  beforeEach(() => {
    getRequest.mockReset();
    getRequestPayload.mockReset();
    getRequestPayloadMeta.mockReset();
    getRequestPayloadPart.mockReset();
  });

  it('still returns the detail when the payload fetch fails — a body error must not sink the page', async () => {
    getRequest.mockResolvedValue(detail());
    getRequestPayloadMeta.mockRejectedValue(new Error('payload timeout'));
    const data = await runLoad('tr_1');
    // The decision trail renders; the payload merely fails open to "not captured".
    expect(data.detail).not.toBeNull();
    expect(data.payload).toEqual({ captured: false });
    expect(data.loadError).toBeUndefined();
    expect(data.requestId).toBe('tr_1');
    expect('traceId' in data).toBe(false);
    expect(getRequestPayload).not.toHaveBeenCalled();
  });

  it('surfaces a retryable error state only when the detail itself fails', async () => {
    getRequest.mockRejectedValue(new Error('not found'));
    getRequestPayloadMeta.mockResolvedValue({ captured: false });
    const data = await runLoad('missing');
    expect(data.detail).toBeNull();
    expect(data.loadError).toBe('not found');
  });
});

describe('safeBackTo (Back-link open-redirect guard)', () => {
  it('keeps a same-app relative path verbatim (filters survive)', () => {
    expect(safeBackTo('/requests?status=error&page=2', '/requests')).toBe(
      '/requests?status=error&page=2',
    );
    expect(safeBackTo('/keys/k1?range=7d', '/requests')).toBe('/keys/k1?range=7d');
  });

  it('falls back for missing / scheme / protocol-relative / backslash targets', () => {
    for (const bad of [null, '', '//evil.com', '/\\evil.com', 'https://evil.com', 'javascript:1']) {
      expect(safeBackTo(bad, '/requests')).toBe('/requests');
    }
  });
});

describe('request detail route module', () => {
  it('exports only SvelteKit-valid names (a stray export 500s the page at runtime)', async () => {
    const mod = await import('./[traceId]/+page.js');
    const valid = new Set([
      'load',
      'prerender',
      'csr',
      'ssr',
      'trailingSlash',
      'config',
      'entries',
    ]);
    expect(Object.keys(mod).filter((k) => !valid.has(k) && !k.startsWith('_'))).toEqual([]);
  });
});
