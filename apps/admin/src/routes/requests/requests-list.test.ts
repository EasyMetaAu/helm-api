import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { goto } from '$app/navigation';
import type { ApiKeyView } from '$lib/api/keys.js';
import type { RequestListItem } from '$lib/api/requests.js';
import { chooseValue, readOptions, shownLabel } from '$lib/test/select';
import { DEFAULT_FILTERS, type RequestsFilters } from '$lib/requests-filters.js';
import ListPage from './+page.svelte';
import { load as loadList } from './+page.js';

// The request list is a READ-ONLY consumer of /admin/api/*: filters live in the URL, rows
// load as you scroll (no pager), and a wide screen previews the open request in a pane.

const listRequests = vi.fn();
const getRequest = vi.fn();
const listKeys = vi.fn();
vi.mock('$lib/api/requests.js', () => ({
  listRequests: (...args: unknown[]) => listRequests(...args),
  getRequest: (...args: unknown[]) => getRequest(...args),
}));
vi.mock('$lib/api/keys.js', () => ({
  listKeys: (...args: unknown[]) => listKeys(...args),
}));

function item(id: string, overrides: Partial<RequestListItem> = {}): RequestListItem {
  return {
    request_id: id,
    trace_id: id,
    ts: '2026-05-31T10:00:00Z',
    key_prefix: 'helm_live_ab12',
    key_name: null,
    session: null,
    requested_model: 'gpt-4o',
    requested_reasoning_effort: null,
    reasoning_effort: null,
    task_type: 'coding',
    complexity: 'high',
    decided_by: 'rules',
    lane: 'premium',
    served_provider: 'anthropic',
    serving_account: { provider_id: 'anthropic', account: 'claude-team-a' },
    final_model: 'claude-x',
    fallback_count: 0,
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

function pageData(over: { filters?: RequestsFilters; keys?: ApiKeyView[] } = {}) {
  return { filters: over.filters ?? DEFAULT_FILTERS, keys: over.keys ?? [] };
}

/** The pages the gateway would return for `total` rows, 50 per page. */
function serve(total: number) {
  listRequests.mockImplementation(async (params: { page?: number; pageSize?: number }) => {
    const page = params.page ?? 1;
    const size = params.pageSize ?? 50;
    const from = (page - 1) * size;
    const count = Math.max(0, Math.min(size, total - from));
    return {
      items: Array.from({ length: count }, (_, i) => item(`req_${from + i + 1}`)),
      total,
      page,
      pageSize: size,
    };
  });
}

// A fake IntersectionObserver the tests can fire by hand.
let observers: Array<{ cb: (e: Array<{ isIntersecting: boolean }>) => void; live: boolean }> = [];
function fireSentinel(): void {
  for (const o of observers.filter((x) => x.live)) o.cb([{ isIntersecting: true }]);
}

beforeEach(() => {
  observers = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      entry: { cb: (e: Array<{ isIntersecting: boolean }>) => void; live: boolean };
      constructor(cb: (e: Array<{ isIntersecting: boolean }>) => void) {
        this.entry = { cb, live: true };
        observers.push(this.entry);
      }
      observe() {}
      unobserve() {}
      disconnect() {
        this.entry.live = false;
      }
    },
  );
  listRequests.mockReset();
  getRequest.mockReset();
  listKeys.mockReset().mockResolvedValue([]);
  vi.mocked(goto).mockClear();
  serve(3);
});
afterEach(() => vi.unstubAllGlobals());

describe('requests list: loading', () => {
  it('loads the first batch of 50 and shows the total above the rows', async () => {
    serve(120);
    render(ListPage, { data: pageData() });
    await waitFor(() => expect(screen.getAllByTestId('request-row')).toHaveLength(50));
    expect(listRequests).toHaveBeenCalledWith(expect.objectContaining({ page: 1, pageSize: 50 }));
    expect(screen.getByTestId('requests-total')).toHaveTextContent('120');
  });

  it('writes the total with thousands separators, never abbreviated', async () => {
    serve(32272);
    render(ListPage, { data: pageData() });
    await waitFor(() =>
      expect(screen.getByTestId('requests-total')).toHaveTextContent('32,272 requests'),
    );
  });

  it('sends the active filters and window with every batch', async () => {
    render(ListPage, {
      data: pageData({
        filters: { range: 'all', status: 'error', decidedBy: 'eval', model: 'gpt', keyId: 'k1' },
      }),
    });
    await waitFor(() => expect(listRequests).toHaveBeenCalled());
    expect(listRequests).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'error',
        decidedBy: 'eval',
        model: 'gpt',
        keyId: 'k1',
        start: undefined,
      }),
    );
  });

  it('loads the next batch when the end marker nears the screen, and stops at the last row', async () => {
    serve(120);
    render(ListPage, { data: pageData() });
    await waitFor(() => expect(screen.getAllByTestId('request-row')).toHaveLength(50));
    fireSentinel();
    await waitFor(() => expect(screen.getAllByTestId('request-row')).toHaveLength(100));
    expect(listRequests).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }));
    fireSentinel();
    await waitFor(() => expect(screen.getAllByTestId('request-row')).toHaveLength(120));
    fireSentinel();
    expect(listRequests).toHaveBeenCalledTimes(3);
  });

  it('shows a spinner row while a batch is loading', async () => {
    let release!: (v: unknown) => void;
    listRequests.mockReturnValueOnce(new Promise((r) => (release = r)));
    render(ListPage, { data: pageData() });
    expect(await screen.findByTestId('requests-loading')).toBeInTheDocument();
    release({ items: [item('a')], total: 1, page: 1, pageSize: 50 });
    await waitFor(() => expect(screen.queryByTestId('requests-loading')).toBeNull());
  });

  it('keeps the rows and offers Retry when a later batch fails', async () => {
    serve(120);
    render(ListPage, { data: pageData() });
    await waitFor(() => expect(screen.getAllByTestId('request-row')).toHaveLength(50));
    listRequests.mockRejectedValueOnce(new Error('boom'));
    fireSentinel();
    const retry = await screen.findByTestId('requests-retry');
    expect(screen.getAllByTestId('request-row')).toHaveLength(50);
    serve(120);
    await fireEvent.click(retry);
    await waitFor(() => expect(screen.getAllByTestId('request-row')).toHaveLength(100));
    expect(screen.queryByTestId('requests-retry')).toBeNull();
  });

  it('shows Retry instead of an empty state when the first batch fails', async () => {
    listRequests.mockRejectedValueOnce(new Error('boom'));
    render(ListPage, { data: pageData() });
    expect(await screen.findByTestId('requests-retry')).toBeInTheDocument();
    expect(screen.queryByTestId('requests-empty')).toBeNull();
  });

  it('shows an empty state when there are no requests', async () => {
    serve(0);
    render(ListPage, { data: pageData() });
    expect(await screen.findByTestId('requests-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('request-row')).toBeNull();
  });

  it('has no pager and no page-size selector', async () => {
    render(ListPage, { data: pageData() });
    await screen.findAllByTestId('request-row');
    expect(screen.queryByTestId('pager-next')).toBeNull();
    expect(screen.queryByTestId('pager-page-size')).toBeNull();
    expect(screen.queryByTestId('pager-status')).toBeNull();
  });

  it('opens an old numbered-page link from the first batch without error', async () => {
    const f = new URLSearchParams('range=7d&page=3&pageSize=100');
    const result = (await loadList({
      url: new URL(`https://admin.test/requests?${f}`),
    } as never)) as {
      filters: RequestsFilters;
    };
    render(ListPage, { data: { filters: result.filters, keys: [] } });
    await screen.findAllByTestId('request-row');
    expect(listRequests).toHaveBeenCalledWith(expect.objectContaining({ page: 1, pageSize: 50 }));
  });
});

describe('requests list: rows', () => {
  it('links each row to its detail route, carrying the current list URL as `from`', async () => {
    render(ListPage, { data: pageData() });
    const links = await screen.findAllByTestId('request-detail-link');
    expect(links[0]).toHaveAttribute('href', '/requests/req_1?from=%2Frequests');
  });

  it('carries the active filters into the detail `from` so Back restores them', async () => {
    render(ListPage, {
      data: pageData({
        filters: { ...DEFAULT_FILTERS, range: '7d', status: 'error', model: 'gpt' },
      }),
    });
    const href = (await screen.findAllByTestId('request-detail-link'))[0]?.getAttribute('href');
    const from = new URL(`http://x${href}`).searchParams.get('from');
    expect(from).toBe('/requests?range=7d&status=error&model=gpt');
  });

  it('navigates to the detail page when the row itself is clicked', async () => {
    render(ListPage, { data: pageData() });
    await fireEvent.click((await screen.findAllByTestId('request-row'))[0]!);
    expect(goto).toHaveBeenCalledWith('/requests/req_1?from=%2Frequests');
  });

  it('clicking a row key scopes the list to that key (key_id filter)', async () => {
    listRequests.mockResolvedValue({
      items: [item('tr_k', { key_id: 'k_42' })],
      total: 1,
      page: 1,
      pageSize: 50,
    });
    render(ListPage, { data: pageData() });
    await fireEvent.click(await screen.findByTestId('key-filter'));
    expect(goto).toHaveBeenCalledWith('?key_id=k_42', expect.anything());
  });

  it('filters a clicked Session across the full retention window', async () => {
    listRequests.mockResolvedValue({
      items: [
        item('tr_s', { session: { ref: 'session_abc', label: 'Support case 42', source: 'h' } }),
      ],
      total: 1,
      page: 1,
      pageSize: 50,
    });
    render(ListPage, { data: pageData() });
    await fireEvent.click(await screen.findByTestId('session-filter'));
    expect(goto).toHaveBeenCalledWith('?range=all&session_ref=session_abc', expect.anything());
  });
});

describe('requests list: toolbar', () => {
  it('lists API keys in the key filter and filters by the selected key_id', async () => {
    render(ListPage, {
      data: pageData({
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

  it('shows the active key in the filter', () => {
    render(ListPage, {
      data: pageData({
        filters: { ...DEFAULT_FILTERS, keyId: 'k_42' },
        keys: [apiKey('k_42', { name: 'Prod', prefix: 'helm_live_prod' })],
      }),
    });
    expect(shownLabel(screen.getByTestId('filter-key'))).toContain('Prod');
  });

  it('maps the All | Succeeded | Failures control onto the status param', async () => {
    render(ListPage, { data: pageData() });
    const group = screen.getByTestId('filter-status');
    expect(within(group).getByTestId('filter-status-all')).toHaveAttribute('aria-checked', 'true');
    await fireEvent.click(within(group).getByTestId('filter-status-error'));
    expect(goto).toHaveBeenLastCalledWith('?status=error', expect.anything());
    await fireEvent.click(within(group).getByTestId('filter-status-ok'));
    expect(goto).toHaveBeenLastCalledWith('?status=ok', expect.anything());
  });

  it('reflects the URL status in the control and clears it with All', async () => {
    render(ListPage, { data: pageData({ filters: { ...DEFAULT_FILTERS, status: 'error' } }) });
    expect(screen.getByTestId('filter-status-error')).toHaveAttribute('aria-checked', 'true');
    await fireEvent.click(screen.getByTestId('filter-status-all'));
    expect(goto).toHaveBeenLastCalledWith('?', expect.anything());
  });

  it('applies the decided-by choice on change', async () => {
    render(ListPage, { data: pageData() });
    await chooseValue(screen.getByTestId('filter-decided-by'), 'eval');
    expect(goto).toHaveBeenLastCalledWith('?decided_by=eval', expect.anything());
  });

  it('explains "Decided by" in an info popover instead of a folded block', async () => {
    render(ListPage, { data: pageData() });
    expect(screen.queryByTestId('decided-by-legend')).toBeNull();
    await userEvent.click(screen.getByTestId('decided-by-info'));
    const legend = await screen.findByTestId('decided-by-legend');
    expect(legend).toHaveTextContent('Layer-1 deterministic rules chose the lane.');
  });

  it('submits the model / lane search on Enter and through a search button', async () => {
    render(ListPage, { data: pageData() });
    await fireEvent.input(screen.getByTestId('filter-model'), { target: { value: 'gpt-5' } });
    await fireEvent.submit(screen.getByTestId('filter-model').closest('form') as HTMLFormElement);
    expect(goto).toHaveBeenLastCalledWith('?model=gpt-5', expect.anything());
    expect(screen.getByTestId('filter-search')).toHaveAttribute('type', 'submit');
  });

  it('submits the session filter as session_ref', async () => {
    render(ListPage, { data: pageData() });
    await fireEvent.input(screen.getByTestId('filter-session'), {
      target: { value: 'session_abc' },
    });
    await fireEvent.submit(screen.getByTestId('filter-session').closest('form') as HTMLFormElement);
    expect(goto).toHaveBeenLastCalledWith('?session_ref=session_abc', expect.anything());
  });

  it('puts the phone filters in a "More filters" sheet', async () => {
    render(ListPage, { data: pageData() });
    await userEvent.click(screen.getByTestId('more-filters'));
    const sheet = await screen.findByRole('dialog', { name: 'More filters' });
    expect(within(sheet).getByTestId('filter-session')).toBeInTheDocument();
  });
});

describe('requests list: active filters', () => {
  it('shows each active filter as a removable chip and removes only that one', async () => {
    render(ListPage, {
      data: pageData({
        filters: {
          ...DEFAULT_FILTERS,
          status: 'error',
          decidedBy: 'eval',
          model: 'gpt',
          keyId: 'k_42',
        },
        keys: [apiKey('k_42', { name: 'Prod', prefix: 'helm_live_prod' })],
      }),
    });
    expect(screen.getByTestId('filter-chip-key')).toHaveTextContent('Prod');
    expect(screen.getByTestId('filter-chip-status')).toHaveTextContent(/error/i);
    expect(screen.getByTestId('filter-chip-decided-by')).toHaveTextContent('eval');
    expect(screen.getByTestId('filter-chip-model')).toHaveTextContent('gpt');
    await fireEvent.click(screen.getByTestId('filter-chip-status-clear'));
    expect(goto).toHaveBeenLastCalledWith(
      '?decided_by=eval&model=gpt&key_id=k_42',
      expect.anything(),
    );
  });

  it('offers "Clear filters" only while something is active, and it resets to the clean URL', async () => {
    const quiet = render(ListPage, { data: pageData() });
    expect(screen.queryByTestId('filter-reset')).toBeNull();
    quiet.unmount();
    render(ListPage, {
      data: pageData({ filters: { range: '7d', status: 'error' } }),
    });
    await fireEvent.click(screen.getByTestId('filter-reset'));
    expect(goto).toHaveBeenLastCalledWith('?', expect.anything());
  });

  it('shows and clears the session scope as a chip', async () => {
    render(ListPage, {
      data: pageData({ filters: { ...DEFAULT_FILTERS, range: 'all', sessionRef: 'session_abc' } }),
    });
    expect(screen.getByTestId('session-filter-chip')).toHaveTextContent('session_abc');
    await fireEvent.click(screen.getByTestId('session-filter-clear'));
    expect(goto).toHaveBeenLastCalledWith('?range=all', expect.anything());
  });

  it('shows and clears legacy exact lane filters without hiding the active scope', async () => {
    render(ListPage, { data: pageData({ filters: { ...DEFAULT_FILTERS, lane: 'premium' } }) });
    expect(screen.getByTestId('lane-filter-chip')).toHaveTextContent('premium');
    await fireEvent.click(screen.getByTestId('lane-filter-clear'));
    expect(goto).toHaveBeenLastCalledWith('?', expect.anything());
  });
});

describe('requests list: list + preview on very wide screens', () => {
  function widen(px: number): void {
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => px,
    });
  }
  afterEach(() => {
    // @ts-expect-error restore jsdom's own getter
    delete HTMLElement.prototype.clientWidth;
  });

  it('opens the request in a pane with ?trace= instead of navigating', async () => {
    widen(2400);
    render(ListPage, { data: pageData() });
    await fireEvent.click((await screen.findAllByTestId('request-row'))[1]!);
    expect(goto).toHaveBeenCalledWith('?trace=req_2', expect.anything());
    expect(goto).not.toHaveBeenCalledWith(expect.stringContaining('/requests/req_2'));
  });

  it('restores the open request from the URL and links to the full page', async () => {
    widen(2400);
    getRequest.mockResolvedValue({
      request_id: 'req_2',
      trace_id: 'req_2',
      ts: '2026-05-31T10:00:00Z',
      key_prefix: 'helm_live_ab12',
      key_name: 'Prod',
      requested_model: 'gpt-4o',
      reasoning_effort: null,
      served_provider: 'anthropic',
      serving_account: null,
      account_trail: [],
      final_model: 'claude-x',
      lane: 'premium',
      status: 'error',
      stream_outcome: 'failed',
      latency_ms: 1200,
      request_body_bytes: null,
      classifier_output: { task_type: 'coding', complexity: 'high', decided_by: 'rules' },
      matched_policy: null,
      policy_reason: null,
      error: { error_class: 'rate_limited', upstream_status: 429, message: 'Slow down' },
      cost_breakdown: { total_usd: 0.002 },
      usage: { measurement: 'reported', input: 10, output: 5, cached: 0, total: 15 },
      tps: null,
    });
    render(ListPage, { data: pageData({ filters: { ...DEFAULT_FILTERS, trace: 'req_2' } }) });
    const pane = await screen.findByTestId('preview-pane');
    await waitFor(() =>
      expect(within(pane).getByTestId('preview-headline')).toHaveTextContent('Slow down'),
    );
    expect(getRequest).toHaveBeenCalledWith('req_2');
    expect(within(pane).getByTestId('preview-open-full')).toHaveAttribute(
      'href',
      expect.stringContaining('/requests/req_2'),
    );
    await fireEvent.click(within(pane).getByTestId('preview-close'));
    expect(goto).toHaveBeenLastCalledWith('?', expect.anything());
  });

  it('explains the routing reason in plain words instead of the raw code', async () => {
    widen(2400);
    getRequest.mockResolvedValue({
      request_id: 'req_2',
      trace_id: 'req_2',
      ts: '2026-05-31T10:00:00Z',
      key_prefix: 'helm_live_ab12',
      key_name: 'Prod',
      requested_model: 'gpt-4o',
      reasoning_effort: null,
      served_provider: 'anthropic',
      serving_account: null,
      account_trail: [],
      final_model: 'claude-x',
      lane: 'premium',
      status: 'ok',
      stream_outcome: 'completed',
      latency_ms: 1200,
      request_body_bytes: null,
      classifier_output: { task_type: 'coding', complexity: 'high', decided_by: 'default' },
      matched_policy: null,
      policy_reason: 'explicit lane passthrough',
      error: null,
      cost_breakdown: { total_usd: 0.002 },
      usage: { measurement: 'reported', input: 10, output: 5, cached: 0, total: 15 },
      tps: null,
    });
    render(ListPage, { data: pageData({ filters: { ...DEFAULT_FILTERS, trace: 'req_2' } }) });
    const pane = await screen.findByTestId('preview-pane');
    await waitFor(() =>
      expect(within(pane).getByTestId('preview-headline')).toHaveTextContent(
        'The client chose this lane directly.',
      ),
    );
    expect(pane).not.toHaveTextContent('explicit lane passthrough');
  });

  it('keeps row clicks as navigation on a normal screen and shows no pane', async () => {
    widen(1200);
    render(ListPage, { data: pageData({ filters: { ...DEFAULT_FILTERS, trace: 'req_2' } }) });
    await screen.findAllByTestId('request-row');
    expect(screen.queryByTestId('preview-pane')).toBeNull();
  });
});

describe('requests list loader', () => {
  it('returns the URL filters and the key choices without fetching rows (rows load on scroll)', async () => {
    listKeys.mockResolvedValue([apiKey('k_1')]);
    const result = (await loadList({
      url: new URL('https://admin.test/requests?status=error&trace=req_9'),
    } as never)) as { filters: RequestsFilters; keys: ApiKeyView[] };
    expect(result.filters).toMatchObject({ status: 'error', trace: 'req_9' });
    expect(result.keys).toHaveLength(1);
    expect(listRequests).not.toHaveBeenCalled();
  });

  it('keeps the page usable when the key-choice fetch fails', async () => {
    listKeys.mockRejectedValue(new Error('down'));
    const result = (await loadList({ url: new URL('https://admin.test/requests') } as never)) as {
      keys: ApiKeyView[];
    };
    expect(result.keys).toEqual([]);
  });
});
