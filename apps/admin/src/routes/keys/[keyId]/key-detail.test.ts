import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { goto } from '$app/navigation';
import type { ApiKeyView, KeyUsage } from '$lib/api/keys.js';
import type { RequestListItem } from '$lib/api/requests.js';
import type { DashboardStats } from '$lib/api/stats.js';
import type { KeyDetailFilters } from '$lib/key-detail-filters.js';

// LayerChart touches window.matchMedia at import time (absent in jsdom) — stub it
// so the components can be imported. The charts are guarded off by the empty
// aggregate in these tests, so the stubs are never instantiated anyway.
vi.mock('layerchart', () => ({ AreaChart: () => {}, PieChart: () => {}, Tooltip: {} }));

// The key page LOADER (scoping + window math + fail-soft) and the COMPONENT (header,
// action bar, tabs) are tested separately, mirroring the dashboard's split.

const mocks = vi.hoisted(() => {
  const emptyStats: DashboardStats = {
    totals: {
      requests: 0,
      okCount: 0,
      errorCount: 0,
      totalCostUsd: null,
      promptTokens: 0,
      completionTokens: 0,
      cachedTokens: 0,
      cacheCreationTokens: 0,
      avgLatencyMs: null,
      avgTps: null,
    },
    series: [],
    byModel: [],
  };
  return {
    emptyStats,
    getKey: vi.fn(),
    getKeysUsage: vi.fn(),
    getStats: vi.fn(),
    listRequests: vi.fn(),
    listLanes: vi.fn(),
    getSettings: vi.fn(),
    updateKey: vi.fn(),
    revokeKey: vi.fn(),
    deleteKey: vi.fn(),
    rotateKey: vi.fn(),
    revealKey: vi.fn(),
    resolveKey: vi.fn(),
    getMemoryStats: vi.fn(),
  };
});

vi.mock('$lib/api/keys.js', () => ({
  getKey: (...a: unknown[]) => mocks.getKey(...a),
  getKeysUsage: (...a: unknown[]) => mocks.getKeysUsage(...a),
  updateKey: (...a: unknown[]) => mocks.updateKey(...a),
  revokeKey: (...a: unknown[]) => mocks.revokeKey(...a),
  deleteKey: (...a: unknown[]) => mocks.deleteKey(...a),
  rotateKey: (...a: unknown[]) => mocks.rotateKey(...a),
  revealKey: (...a: unknown[]) => mocks.revealKey(...a),
}));
vi.mock('$lib/api/lanes.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/api/lanes.js')>()),
  listLanes: (...a: unknown[]) => mocks.listLanes(...a),
}));
vi.mock('$lib/api/settings.js', () => ({
  getSettings: (...a: unknown[]) => mocks.getSettings(...a),
}));
vi.mock('$lib/api/stats.js', () => ({
  EMPTY_STATS: mocks.emptyStats,
  getStats: (...a: unknown[]) => mocks.getStats(...a),
}));
vi.mock('$lib/api/requests.js', () => ({
  listRequests: (...a: unknown[]) => mocks.listRequests(...a),
}));
vi.mock('$lib/api/memory.js', () => ({
  resolveKey: (...a: unknown[]) => mocks.resolveKey(...a),
  getMemoryStats: (...a: unknown[]) => mocks.getMemoryStats(...a),
}));

import { load } from './+page.js';
import KeyDetailPage from './+page.svelte';

function keyView(overrides: Partial<ApiKeyView> = {}): ApiKeyView {
  return {
    key_id: 'k1',
    prefix: 'helm_live_ab12',
    role: 'user',
    name: 'Prod backend',
    allowed_lanes: ['balanced'],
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

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('key detail loader', () => {
  const loadKey = (search = '') =>
    load({
      params: { keyId: 'k1' },
      url: new URL(`https://admin.test/keys/k1${search}`),
    } as never) as Promise<Record<string, unknown>>;

  beforeEach(() => {
    vi.restoreAllMocks();
    mocks.getKey.mockReset().mockResolvedValue(keyView());
    mocks.getStats.mockReset().mockResolvedValue(mocks.emptyStats);
    mocks.getKeysUsage.mockReset().mockResolvedValue([]);
    mocks.listLanes.mockReset().mockResolvedValue([{ name: 'economy' }, { name: 'balanced' }]);
    mocks.listRequests.mockReset();
    mocks.getSettings.mockReset().mockResolvedValue({
      rate_limit_enabled: true,
      rate_limit_default_rpm: 120,
      rate_limit_default_tpm: 0,
    });
  });

  it('loads the system rate-limit default, and falls back to null when settings fail', async () => {
    expect((await loadKey()).rateDefaults).toEqual({ enabled: true, rpm: 120, tpm: 0 });
    mocks.getSettings.mockRejectedValue(new Error('down'));
    expect((await loadKey()).rateDefaults).toBeNull();
  });

  it('scopes getStats to the key id and the resolved today window', async () => {
    const now = Date.UTC(2026, 5, 17, 12);
    vi.spyOn(Date, 'now').mockReturnValue(now);

    const result = await loadKey();

    expect(mocks.getStats.mock.calls[0]?.[0]).toMatchObject({ key_id: 'k1' });
    // Default 'today' window: start = local midnight (TZ-independent recompute), end = now.
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    expect(mocks.getStats.mock.calls[0]?.[0]).toMatchObject({
      start: midnight.getTime(),
      end: now,
    });
    expect((result.filters as KeyDetailFilters).range).toBe('today');
    expect((result.filters as KeyDetailFilters).tab).toBe('overview');
    // The request list belongs to its own tab now: the loader no longer fetches it.
    expect(mocks.listRequests).not.toHaveBeenCalled();
  });

  it("returns this key's rollup for TODAY whatever window the usage tab is on", async () => {
    const now = Date.UTC(2026, 5, 17, 12);
    vi.spyOn(Date, 'now').mockReturnValue(now);
    const mine: KeyUsage = {
      key_id: 'k1',
      requests: 7,
      error_count: 1,
      cost_usd: 0.4,
      total_tokens: 90,
    };
    mocks.getKeysUsage.mockResolvedValue([{ ...mine, key_id: 'other' }, mine]);

    const result = await loadKey('?range=30d&tab=usage');

    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    expect(mocks.getKeysUsage).toHaveBeenCalledWith({ start: midnight.getTime() });
    expect(result.todayUsage).toEqual(mine);
    expect(result.lanes).toEqual(['economy', 'balanced']);
    expect((result.filters as KeyDetailFilters).tab).toBe('usage');
  });

  it('starts stats, today usage and lanes concurrently after the key resolves', async () => {
    const stats = deferred<DashboardStats>();
    mocks.getStats.mockReset().mockReturnValueOnce(stats.promise);

    const loading = loadKey();
    await vi.waitFor(() => expect(mocks.getStats).toHaveBeenCalledOnce());
    // The other reads do not wait for the slow one.
    expect(mocks.getKeysUsage).toHaveBeenCalledOnce();
    expect(mocks.listLanes).toHaveBeenCalledOnce();

    stats.resolve(mocks.emptyStats);
    await loading;
  });

  it('resolves a custom date range to [midnight(start), midnight(end)+1day)', async () => {
    await loadKey('?start=2026-06-01&end=2026-06-01');
    const arg = mocks.getStats.mock.calls[0]?.[0] as { start: number; end: number };
    expect(arg.start).toBe(new Date('2026-06-01T00:00:00').getTime());
    expect(arg.end).toBe(new Date('2026-06-02T00:00:00').getTime());
  });

  it('throws 404 only when the key genuinely does not exist (getKey → null)', async () => {
    mocks.getKey.mockResolvedValue(null);
    await expect(
      load({ params: { keyId: 'nope' }, url: new URL('https://admin.test/keys/nope') } as never),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('propagates a non-404 admin-API failure instead of masking it as 404', async () => {
    mocks.getKey.mockRejectedValue(new Error('keys api 503'));
    // The real error must surface (a load error), NOT a misleading "key not found".
    await expect(loadKey()).rejects.toThrow(/503/);
  });

  it('fails soft: a stats / usage / lanes error still renders the page', async () => {
    mocks.getStats.mockRejectedValue(new Error('boom'));
    mocks.getKeysUsage.mockRejectedValue(new Error('boom'));
    mocks.listLanes.mockRejectedValue(new Error('boom'));
    const result = await loadKey();
    expect((result.stats as { total: number }).total).toBe(0);
    expect(result.todayUsage).toBeNull();
    expect(result.lanes).toEqual([]);
  });
});

function requestItem(traceId: string): RequestListItem {
  return {
    request_id: traceId,
    trace_id: traceId,
    ts: new Date(1_700_000_000_000).toISOString(),
    key_prefix: 'helm_live_ab12',
    key_name: 'Prod backend',
    session: null,
    requested_model: 'gpt-4o',
    requested_reasoning_effort: null,
    reasoning_effort: null,
    task_type: 'coding',
    complexity: 'complex',
    decided_by: 'rules',
    lane: 'balanced',
    served_provider: 'openai',
    serving_account: null,
    final_model: 'gpt-4o',
    fallback_count: 0,
    status: 'ok',
    stream_outcome: 'completed',
    latency_ms: 1200,
    cost_usd: 0.004,
    request_body_bytes: null,
    usage: {
      measurement: 'reported',
      input: 100,
      output: 20,
      cached: 0,
      cacheCreation: 0,
      nonCached: 100,
      total: 120,
    },
    tps: 30,
  };
}

function pageData(
  over: {
    key?: ApiKeyView;
    filters?: Partial<KeyDetailFilters>;
    todayUsage?: KeyUsage | null;
    total?: number;
    rateDefaults?: { enabled: boolean; rpm: number; tpm: number } | null;
  } = {},
) {
  return {
    key: over.key ?? keyView(),
    keyId: 'k1',
    filters: { range: 'today', ...over.filters } as KeyDetailFilters,
    bucket: 'hour' as const,
    // Empty aggregate → charts render their empty-state, LayerChart never mounts.
    agg: mocks.emptyStats,
    lanes: ['economy', 'balanced'],
    rateDefaults: over.rateDefaults === undefined ? null : over.rateDefaults,
    todayUsage:
      over.todayUsage === undefined
        ? { key_id: 'k1', requests: 12, error_count: 2, cost_usd: 0.25, total_tokens: 3400 }
        : over.todayUsage,
    stats: {
      total: over.total ?? 42,
      ok: 40,
      errors: 2,
      successRate: 95,
      avgLatency: 90_000,
      avgTps: 30,
      totalCost: 0.5,
      totalTokens: 1500,
      inputTokens: 1200,
      outputTokens: 300,
      cachedTokens: 100,
      cacheHitRate: 8,
    },
  };
}

// A fake IntersectionObserver the tests never fire (batches are loaded on reset).
beforeEach(() => {
  vi.mocked(goto).mockClear();
  for (const m of [
    mocks.updateKey,
    mocks.revokeKey,
    mocks.deleteKey,
    mocks.rotateKey,
    mocks.revealKey,
  ]) {
    m.mockReset();
  }
  mocks.updateKey.mockResolvedValue(undefined);
  mocks.revokeKey.mockResolvedValue({ revoked: 'k1' });
  mocks.deleteKey.mockResolvedValue({ deleted: 'k1' });
  mocks.listRequests
    .mockReset()
    .mockResolvedValue({ items: [requestItem('tr_1')], total: 60, page: 1, pageSize: 50 });
  mocks.resolveKey
    .mockReset()
    .mockResolvedValue({ key_id: 'k1', accountId: 'acct_1', projectId: null });
  mocks.getMemoryStats.mockReset().mockResolvedValue({
    generatedAt: '2026-06-17T00:00:00.000Z',
    scope: {},
    storage: {
      threads: 3,
      messages: 10,
      observations: 4,
      facts: 9,
      activeFacts: 8,
      reflections: 2,
      activeReflections: 2,
    },
    queue: {},
    activity: {
      lastMessageAt: null,
      lastObservationAt: null,
      lastFactUpdatedAt: '2026-06-17T08:00:00.000Z',
      lastReflectionUpdatedAt: null,
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('key page: header and action bar', () => {
  it('shows the name, prefix, status and role', () => {
    render(KeyDetailPage, { data: pageData() });
    const header = screen.getByTestId('page-header');
    expect(within(header).getByRole('heading', { name: /prod backend/i })).toBeInTheDocument();
    expect(within(header).getByText('helm_live_ab12')).toBeInTheDocument();
    expect(within(header).getByText('active')).toBeInTheDocument();
    expect(within(header).getByText('Standard key')).toBeInTheDocument();
  });

  it('leaves "Share with a teammate" out of the ⋯ menu of an admin key', async () => {
    render(KeyDetailPage, { data: pageData({ key: keyView({ role: 'root' }) }) });
    await fireEvent.click(within(screen.getByTestId('key-action-bar')).getByTestId('key-menu'));
    const menu = within(screen.getByRole('dialog', { name: 'More actions' }));
    expect(menu.getByRole('button', { name: /view full key/i })).toBeInTheDocument();
    expect(menu.queryByRole('button', { name: /share with a teammate/i })).toBeNull();
  });

  it('puts Edit, Disable, Rotate and Revoke on the page, and the rest in the ⋯ menu', async () => {
    render(KeyDetailPage, { data: pageData() });
    const bar = screen.getByTestId('key-action-bar');
    for (const name of [/^edit$/i, /^disable$/i, /^rotate$/i, /^revoke$/i]) {
      expect(within(bar).getByRole('button', { name })).toBeInTheDocument();
    }
    await fireEvent.click(within(bar).getByTestId('key-menu'));
    const menu = within(screen.getByRole('dialog', { name: 'More actions' }));
    expect(menu.getByRole('button', { name: /view full key/i })).toBeInTheDocument();
    expect(menu.getByRole('button', { name: /share with a teammate/i })).toBeInTheDocument();
    expect(menu.getByRole('button', { name: /connect a client/i })).toBeInTheDocument();
    // Not repeated: the bar already has them.
    expect(menu.queryByRole('button', { name: /^(edit|rotate|revoke)$/i })).toBeNull();
  });

  it('opens the same Edit dialog as the list and saves through updateKey', async () => {
    render(KeyDetailPage, { data: pageData() });
    await fireEvent.click(screen.getByRole('button', { name: /^edit$/i }));
    const dialog = screen.getByRole('dialog', { name: /edit key/i });
    await fireEvent.input(within(dialog).getByLabelText(/^name$/i), {
      target: { value: 'Renamed' },
    });
    await fireEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
    await waitFor(() =>
      expect(mocks.updateKey).toHaveBeenCalledWith(
        'k1',
        expect.objectContaining({ name: 'Renamed' }),
      ),
    );
    // The header follows the saved name without a reload.
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Renamed' })).toBeInTheDocument(),
    );
  });

  it('disables and re-enables the key in place', async () => {
    render(KeyDetailPage, { data: pageData() });
    await fireEvent.click(screen.getByRole('button', { name: /^disable$/i }));
    await waitFor(() => expect(mocks.updateKey).toHaveBeenCalledWith('k1', { suspended: true }));
    expect(await screen.findByRole('button', { name: /^enable$/i })).toBeInTheDocument();
    expect(within(screen.getByTestId('page-header')).getByText('disabled')).toBeInTheDocument();
  });

  it('asks before revoking, then shows the key as revoked and drops the other actions', async () => {
    render(KeyDetailPage, { data: pageData() });
    await fireEvent.click(screen.getByRole('button', { name: /^revoke$/i }));
    const dialog = screen.getByRole('dialog', { name: /confirm revoke/i });
    expect(mocks.revokeKey).not.toHaveBeenCalled();
    await fireEvent.click(within(dialog).getByRole('button', { name: /confirm/i }));
    await waitFor(() => expect(mocks.revokeKey).toHaveBeenCalledWith('k1'));
    await waitFor(() =>
      expect(within(screen.getByTestId('page-header')).getByText('revoked')).toBeInTheDocument(),
    );
    expect(screen.queryByRole('button', { name: /^(edit|disable|rotate|revoke)$/i })).toBeNull();
  });

  it('deleting a revoked key sends you back to the list', async () => {
    render(KeyDetailPage, { data: pageData({ key: keyView({ disabled: true }) }) });
    await fireEvent.click(screen.getByTestId('key-menu'));
    await fireEvent.click(
      within(screen.getByRole('dialog', { name: 'More actions' })).getByRole('button', {
        name: /^delete$/i,
      }),
    );
    await fireEvent.click(
      within(screen.getByRole('dialog', { name: /confirm delete/i })).getByRole('button', {
        name: /confirm/i,
      }),
    );
    await waitFor(() => expect(mocks.deleteKey).toHaveBeenCalledWith('k1'));
    await waitFor(() => expect(goto).toHaveBeenCalledWith('/keys'));
  });

  it('shows no actions at all for the server-managed internal key', () => {
    render(KeyDetailPage, { data: pageData({ key: keyView({ key_id: 'k_internal' }) }) });
    expect(screen.queryByTestId('key-menu')).toBeNull();
    expect(screen.queryByRole('button', { name: /^(edit|disable|rotate|revoke)$/i })).toBeNull();
  });
});

describe('key page: tabs', () => {
  it('shows Overview, Usage, Requests and Memory, with the active one from the URL', () => {
    render(KeyDetailPage, { data: pageData({ filters: { tab: 'usage' } }) });
    const tabs = screen.getAllByRole('tab').map((el) => el.textContent?.trim());
    expect(tabs).toEqual(['Overview', 'Usage', 'Requests', 'Memory']);
    expect(screen.getByTestId('key-tab-usage')).toHaveAttribute('aria-selected', 'true');
  });

  it('writes the chosen tab to the URL and keeps the window', async () => {
    render(KeyDetailPage, { data: pageData({ filters: { range: '7d', tab: 'overview' } }) });
    await fireEvent.click(screen.getByTestId('key-tab-requests'));
    expect(goto).toHaveBeenLastCalledWith('?tab=requests&range=7d', expect.anything());
    await fireEvent.click(screen.getByTestId('key-tab-overview'));
    expect(goto).toHaveBeenLastCalledWith('?range=7d', expect.anything());
  });
});

describe('key page: overview', () => {
  it('reads the configuration as grouped settings', () => {
    render(KeyDetailPage, {
      data: pageData({
        key: keyView({
          allow_fast_mode: true,
          allowed_lanes: ['balanced'],
          rate_limit_rpm: 60,
          max_reasoning_effort: 'high',
        }),
      }),
    });
    const settings = within(screen.getByTestId('key-settings'));
    expect(settings.getByRole('heading', { name: /configuration/i })).toBeInTheDocument();
    expect(settings.getByText('balanced')).toBeInTheDocument();
    expect(settings.getByText('Only through lanes')).toBeInTheDocument();
    expect(settings.getByText(/^yes$/i)).toBeInTheDocument();
    expect(settings.getByText(/RPM: 60/)).toBeInTheDocument();
    expect(settings.getByText('High')).toBeInTheDocument();
  });

  it('says a key without its own limit follows the system default, with its value', () => {
    render(KeyDetailPage, {
      data: pageData({
        key: keyView({ rate_limit_rpm: null, rate_limit_tpm: null }),
        rateDefaults: { enabled: true, rpm: 120, tpm: 0 },
      }),
    });
    const settings = within(screen.getByTestId('key-settings'));
    expect(
      settings.getByText(
        'RPM: Follows system default (120) · TPM: Follows system default (Unlimited)',
      ),
    ).toBeInTheDocument();
    expect(settings.queryByText(/: Default/)).not.toBeInTheDocument();
  });

  it('says "All lanes" and plain words for an unrestricted key', () => {
    render(KeyDetailPage, {
      data: pageData({ key: keyView({ allowed_lanes: null, allow_custom_model: true }) }),
    });
    const settings = within(screen.getByTestId('key-settings'));
    expect(settings.getByText('All lanes')).toBeInTheDocument();
    expect(settings.getByText('Can use any model directly')).toBeInTheDocument();
  });

  it("shows today's headline numbers from the same rollup the list uses", () => {
    render(KeyDetailPage, { data: pageData() });
    const today = within(screen.getByTestId('key-today'));
    expect(today.getByTestId('today-requests')).toHaveTextContent('12');
    expect(today.getByTestId('today-errors')).toHaveTextContent('2');
    expect(today.getByTestId('today-spend')).toHaveTextContent('$0.25');
    expect(today.getByTestId('today-tokens')).toHaveTextContent('3.4K');
  });

  it('says so plainly when the key has had no traffic today', () => {
    render(KeyDetailPage, { data: pageData({ todayUsage: null }) });
    expect(screen.getByTestId('today-empty')).toHaveTextContent('No requests from this key today.');
  });

  it('always links the Memory setting to the scoped memory view — even when memory is off', () => {
    const { unmount } = render(KeyDetailPage, {
      data: pageData({ key: keyView({ memory_mode: 'inject', memory_project_id: 'proj-a' }) }),
    });
    // `base` resolves to '' in the test env → /memory?key=k1 (the key's own scope).
    expect(screen.getByRole('link', { name: /manage memory/i }).getAttribute('href')).toBe(
      '/memory?key=k1',
    );
    unmount();
    // Switching memory off does not erase what the key already learned, so the way to it stays.
    render(KeyDetailPage, {
      data: pageData({ key: keyView({ memory_mode: 'off', memory_project_id: 'lukin-personal' }) }),
    });
    expect(screen.getByRole('link', { name: /manage memory/i }).getAttribute('href')).toBe(
      '/memory?key=k1',
    );
  });

  it('shows whether request-content storage inherits or overrides the system setting', () => {
    const { unmount } = render(KeyDetailPage, {
      data: pageData({ key: keyView({ request_content_mode: 'payload' }) }),
    });
    expect(screen.getByText('Full payload for every request')).toBeInTheDocument();
    unmount();
    render(KeyDetailPage, { data: pageData({ key: keyView({ request_content_mode: null }) }) });
    expect(screen.getByText('Inherit system setting')).toBeInTheDocument();
  });

  it('keeps the weekly budget status: next reset and used / remaining', () => {
    render(KeyDetailPage, {
      data: pageData({
        key: keyView({
          budget_requests: 2,
          budget_weekly_anchor: '2026-11-09T00:00:00.000Z',
          over_budget_behavior: 'reject',
          weekly_budget: {
            anchor: '2026-11-09T00:00:00.000Z',
            cycle_start: '2026-11-09T00:00:00.000Z',
            resets_at: '2026-11-16T00:00:00.000Z',
            requests: { limit: 2, used: 1, remaining: 1 },
            tokens: null,
            spend_usd: null,
          } as never,
        }),
      }),
    });
    const budget = within(screen.getByTestId('key-budget'));
    expect(budget.getByText(/Next reset/)).toBeInTheDocument();
    expect(budget.getByText(/1 used, 1 remaining of 2/)).toBeInTheDocument();
    expect(budget.getByText('Over budget: reject requests')).toBeInTheDocument();
  });
});

describe('key page: usage', () => {
  it('shows the headline cards and chart cards when the window has requests', () => {
    render(KeyDetailPage, { data: pageData({ filters: { tab: 'usage' } }) });
    expect(screen.getByTestId('stat-requests')).toHaveTextContent('42');
    expect(screen.getByTestId('stat-latency')).toHaveTextContent('1.5min');
    expect(screen.getByTestId('trend-card')).toBeInTheDocument();
    expect(screen.queryByTestId('key-usage-empty')).toBeNull();
  });

  it('shows ONE friendly empty state, not a wall of zeros, when the window has no requests', () => {
    render(KeyDetailPage, { data: pageData({ filters: { tab: 'usage' }, total: 0 }) });
    expect(screen.getByTestId('key-usage-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('stat-requests')).toBeNull();
    expect(screen.queryByTestId('trend-card')).toBeNull();
    // The period can still be changed from the empty state.
    expect(screen.getByTestId('range-30d')).toBeInTheDocument();
  });

  it('changing the period keeps the usage tab', async () => {
    render(KeyDetailPage, { data: pageData({ filters: { tab: 'usage' } }) });
    await fireEvent.click(screen.getByTestId('range-7d'));
    expect(goto).toHaveBeenLastCalledWith('?tab=usage&range=7d', expect.anything());
  });
});

describe('key page: requests', () => {
  it("lists this key's requests, scoped to the key and the window", async () => {
    render(KeyDetailPage, { data: pageData({ filters: { tab: 'requests' } }) });
    await screen.findByTestId('request-detail-link');
    const call = mocks.listRequests.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call).toMatchObject({ keyId: 'k1', page: 1, pageSize: 50 });
    expect(typeof call.start).toBe('number');
    expect(screen.getByTestId('key-requests-total')).toHaveTextContent('60');
  });

  it('opens a request carrying THIS tab as `from`, so Back and prev/next stay on this key', async () => {
    render(KeyDetailPage, { data: pageData({ filters: { tab: 'requests', range: '7d' } }) });
    const link = await screen.findByTestId('request-detail-link');
    expect(link.getAttribute('href')).toBe(
      `/requests/tr_1?from=${encodeURIComponent('/keys/k1?tab=requests&range=7d')}`,
    );
  });

  it('links to the global list for this key on the same window', async () => {
    render(KeyDetailPage, { data: pageData({ filters: { tab: 'requests', range: '7d' } }) });
    expect(screen.getByTestId('view-all-requests')).toHaveAttribute(
      'href',
      '/requests?range=7d&key_id=k1',
    );
  });

  it('carries a custom date range into the global list', () => {
    render(KeyDetailPage, {
      data: pageData({
        filters: { tab: 'requests', startDate: '2026-06-01', endDate: '2026-06-03' },
      }),
    });
    expect(screen.getByTestId('view-all-requests')).toHaveAttribute(
      'href',
      '/requests?start=2026-06-01&end=2026-06-03&key_id=k1',
    );
  });

  it('says so when the window has none, and never fetches on the other tabs', async () => {
    mocks.listRequests.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50 });
    const { unmount } = render(KeyDetailPage, {
      data: pageData({ filters: { tab: 'requests' } }),
    });
    expect(await screen.findByTestId('key-requests-empty')).toBeInTheDocument();
    unmount();
    mocks.listRequests.mockClear();
    render(KeyDetailPage, { data: pageData({ filters: { tab: 'overview' } }) });
    await new Promise((r) => setTimeout(r, 0));
    expect(mocks.listRequests).not.toHaveBeenCalled();
  });
});

describe('key page: memory', () => {
  it("summarises this key's memory and links to the memory page filtered to the key", async () => {
    render(KeyDetailPage, { data: pageData({ filters: { tab: 'memory' } }) });
    await waitFor(() => expect(screen.getByTestId('memory-facts')).toHaveTextContent('8'));
    expect(screen.getByTestId('memory-reflections')).toHaveTextContent('2');
    expect(mocks.resolveKey).toHaveBeenCalledWith('k1');
    expect(mocks.getMemoryStats).toHaveBeenCalledWith({ accountId: 'acct_1' });
    expect(screen.getByTestId('open-memory')).toHaveAttribute('href', '/memory?key=k1');
  });

  it('keeps the link when the summary cannot be read', async () => {
    mocks.resolveKey.mockRejectedValue(new Error('boom'));
    render(KeyDetailPage, { data: pageData({ filters: { tab: 'memory' } }) });
    expect(await screen.findByTestId('key-memory-error')).toBeInTheDocument();
    expect(screen.getByTestId('open-memory')).toBeInTheDocument();
  });
});
