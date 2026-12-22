import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { goto, pushState, replaceState } from '$app/navigation';
import { resetMockPage, setMockPage } from '$lib/test/app-stores.mock';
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
    expect((result.filters as KeyDetailFilters).section).toBe('overview');
    // The request list loads from the page as it scrolls near: the loader does not fetch it.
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

    const result = await loadKey('?range=30d&section=usage');

    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    expect(mocks.getKeysUsage).toHaveBeenCalledWith({ start: midnight.getTime() });
    expect(result.todayUsage).toEqual(mine);
    expect(result.lanes).toEqual(['economy', 'balanced']);
    expect((result.filters as KeyDetailFilters).section).toBe('usage');
  });

  it('reads an old ?tab= link as the section of the same name', async () => {
    expect(((await loadKey('?tab=requests')).filters as KeyDetailFilters).section).toBe('requests');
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

// The requests list loads when its section comes near the screen: a fake observer that
// reports "visible" as soon as something is observed stands in for the scroll.
function stubIntersection(): void {
  class AlwaysVisible {
    constructor(private readonly callback: (entries: Array<{ isIntersecting: boolean }>) => void) {}
    observe(): void {
      this.callback([{ isIntersecting: true }]);
    }
    disconnect(): void {}
  }
  vi.stubGlobal('IntersectionObserver', AlwaysVisible);
}

describe('key page: header and action bar', () => {
  it('shows the name, prefix, status and role', () => {
    render(KeyDetailPage, { data: pageData() });
    const header = screen.getByTestId('page-header');
    expect(within(header).getByRole('heading', { name: /prod backend/i })).toBeInTheDocument();
    expect(within(header).getByText('helm_live_ab12')).toBeInTheDocument();
    expect(within(header).getByText('active')).toBeInTheDocument();
    expect(within(header).getByText('Standard key')).toBeInTheDocument();
  });

  it('keeps the admin-key warning as a muted line under the title', () => {
    render(KeyDetailPage, { data: pageData({ key: keyView({ role: 'root' }) }) });
    expect(
      within(screen.getByTestId('page-header')).getByText(
        'Management plane only — do not feed production traffic.',
      ),
    ).toBeInTheDocument();
  });

  it('leaves "Share with a teammate" out of the ⋯ menu of an admin key', async () => {
    render(KeyDetailPage, { data: pageData({ key: keyView({ role: 'root' }) }) });
    await fireEvent.click(within(screen.getByTestId('key-action-bar')).getByTestId('key-menu'));
    const menu = within(screen.getByRole('dialog', { name: 'More actions' }));
    expect(menu.getByRole('button', { name: /view full key/i })).toBeInTheDocument();
    expect(menu.queryByRole('button', { name: /share with a teammate/i })).toBeNull();
  });

  it('puts Edit, Disable and Rotate on the page, and the rest in the ⋯ menu with Revoke last', async () => {
    render(KeyDetailPage, { data: pageData() });
    const bar = screen.getByTestId('key-action-bar');
    for (const name of [/^edit$/i, /^disable$/i, /^rotate$/i]) {
      expect(within(bar).getByRole('button', { name })).toBeInTheDocument();
    }
    // Revoke is not one click away from Edit.
    expect(within(bar).queryByRole('button', { name: /^revoke$/i })).toBeNull();
    await fireEvent.click(within(bar).getByTestId('key-menu'));
    const panel = screen.getByRole('dialog', { name: 'More actions' });
    const menu = within(panel);
    expect(menu.getByRole('button', { name: /view full key/i })).toBeInTheDocument();
    expect(menu.getByRole('button', { name: /share with a teammate/i })).toBeInTheDocument();
    expect(menu.getByRole('button', { name: /connect a client/i })).toBeInTheDocument();
    // Not repeated: the bar already has them.
    expect(menu.queryByRole('button', { name: /^(edit|rotate)$/i })).toBeNull();
    // Revoke: last item, red, under a divider.
    const items = menu.getAllByRole('button');
    const revoke = menu.getByRole('button', { name: /^revoke$/i });
    expect(items[items.length - 1]).toBe(revoke);
    expect(revoke.className).toContain('menu-item-danger');
    expect(revoke.previousElementSibling?.tagName).toBe('HR');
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
    await fireEvent.click(screen.getByTestId('key-menu'));
    await fireEvent.click(
      within(screen.getByRole('dialog', { name: 'More actions' })).getByRole('button', {
        name: /^revoke$/i,
      }),
    );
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

describe('key page: one flat page', () => {
  beforeEach(() => {
    vi.mocked(pushState).mockReset();
    vi.mocked(replaceState).mockReset();
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {});
    setMockPage({ path: '/keys/k1' });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetMockPage();
  });

  it('shows today, configuration, usage, memory and requests together, with no tabs', () => {
    render(KeyDetailPage, { data: pageData() });
    expect(screen.queryAllByRole('tab')).toHaveLength(0);
    expect(
      screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent?.trim()),
    ).toEqual(
      expect.arrayContaining([
        'Today',
        'Access',
        'Limits',
        'Content and memory',
        'Usage',
        'Memory',
        'Requests',
      ]),
    );
    for (const id of [
      'key-today',
      'key-access',
      'key-limits-card',
      'key-content',
      'key-usage',
      'key-memory-section',
      'key-requests',
    ]) {
      expect(screen.getByTestId(id)).toBeInTheDocument();
    }
  });

  it('is a canvas page of cards, each one a single object, none inside another', () => {
    render(KeyDetailPage, { data: pageData() });
    expect(screen.getByTestId('key-page')).toHaveAttribute('data-canvas', 'true');
    const grid = screen.getByTestId('key-grid');
    const cards = Array.from(grid.querySelectorAll('[data-ui="card"]'));
    expect(cards.length).toBeGreaterThanOrEqual(7);
    for (const card of cards) expect(card.parentElement?.closest('[data-ui="card"]')).toBeNull();
  });

  it('keeps the section anchors on the cards the bar scrolls to', () => {
    render(KeyDetailPage, { data: pageData() });
    for (const id of ['overview', 'usage', 'memory', 'requests']) {
      expect(document.getElementById(id)).toHaveAttribute('data-ui', 'card');
    }
  });

  it('lists the sections in the bar in page order, the top one current', () => {
    render(KeyDetailPage, { data: pageData() });
    const bar = within(screen.getByTestId('key-sections'));
    expect(bar.getAllByRole('link').map((el) => el.textContent?.trim())).toEqual([
      'Overview',
      'Usage',
      'Memory',
      'Requests',
    ]);
    expect(screen.getByTestId('key-tab-overview')).toHaveAttribute('aria-current', 'location');
    expect(Element.prototype.scrollIntoView).not.toHaveBeenCalled();
  });

  it('opens on the section named in the address and scrolls to it', () => {
    setMockPage({ path: '/keys/k1?section=usage' });
    render(KeyDetailPage, { data: pageData({ filters: { section: 'usage' } }) });
    expect(screen.getByTestId('key-tab-usage')).toHaveAttribute('aria-current', 'location');
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it('rewrites an old ?tab= address to ?section= once, keeping the window', () => {
    setMockPage({ path: '/keys/k1?tab=requests&range=7d' });
    render(KeyDetailPage, { data: pageData({ filters: { section: 'requests', range: '7d' } }) });
    expect(vi.mocked(replaceState)).toHaveBeenCalledWith('?section=requests&range=7d', {});
  });

  it('choosing a section pushes ?section= and keeps the window', async () => {
    render(KeyDetailPage, { data: pageData({ filters: { range: '7d' } }) });
    await fireEvent.click(screen.getByTestId('key-tab-requests'));
    expect(vi.mocked(pushState)).toHaveBeenLastCalledWith('?section=requests&range=7d', {});
    await fireEvent.click(screen.getByTestId('key-tab-overview'));
    expect(vi.mocked(pushState)).toHaveBeenLastCalledWith('?range=7d', {});
  });

  it('Back after a section click goes to the section before it, even though page.url never moved', async () => {
    setMockPage({ path: '/keys/k1' });
    render(KeyDetailPage, { data: pageData() });
    await fireEvent.click(screen.getByTestId('key-tab-requests'));
    expect(screen.getByTestId('key-tab-requests')).toHaveAttribute('aria-current', 'location');
    // Back: the address is the one the page was opened on; `page.url` still says the same.
    setMockPage({ path: '/keys/k1' });
    await waitFor(() =>
      expect(screen.getByTestId('key-tab-overview')).toHaveAttribute('aria-current', 'location'),
    );
  });

  it('"See usage" jumps to the usage section', async () => {
    render(KeyDetailPage, { data: pageData() });
    await fireEvent.click(screen.getByRole('link', { name: /see usage/i }));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    expect(vi.mocked(pushState)).toHaveBeenLastCalledWith('?section=usage', {});
  });
});

describe('key page: today and configuration', () => {
  it('reads the configuration as three groups of facts', () => {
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
    const settings = within(screen.getByTestId('key-grid'));
    expect(
      ['key-access', 'key-limits-card', 'key-content'].map((id) =>
        within(screen.getByTestId(id)).getByRole('heading').textContent?.trim(),
      ),
    ).toEqual(['Access', 'Limits', 'Content and memory']);
    expect(settings.getByText('balanced')).toBeInTheDocument();
    expect(settings.getByText('Only through lanes')).toBeInTheDocument();
    expect(settings.getByText(/^yes$/i)).toBeInTheDocument();
    // The per-minute limit is split in two facts; only the one that is set shows.
    expect(settings.getByText('Requests per minute')).toBeInTheDocument();
    expect(settings.getByText('60')).toBeInTheDocument();
    expect(settings.queryByText('Tokens per minute')).toBeNull();
    expect(settings.getByText('High')).toBeInTheDocument();
  });

  it('collapses limits left at their default into one sentence, not five "unlimited" rows', () => {
    render(KeyDetailPage, { data: pageData() });
    const settings = within(screen.getByTestId('key-grid'));
    expect(screen.getByTestId('key-limits-default')).toHaveTextContent(
      'All limits follow the system default (unlimited).',
    );
    for (const label of [
      'Requests per minute',
      'Tokens per minute',
      'Concurrency',
      'Max reasoning effort',
      'Budget',
    ]) {
      expect(settings.queryByText(label)).toBeNull();
    }
  });

  it('keeps the rest of the limits in the sentence when some are set', () => {
    render(KeyDetailPage, { data: pageData({ key: keyView({ concurrency_limit: 4 }) }) });
    expect(screen.getByTestId('key-limits-default')).toHaveTextContent(
      'The other limits follow the system default (unlimited).',
    );
    expect(within(screen.getByTestId('key-grid')).getByText('Concurrency')).toBeInTheDocument();
  });

  it('shows a limit that follows a REAL system default, with its value', () => {
    render(KeyDetailPage, {
      data: pageData({ rateDefaults: { enabled: true, rpm: 120, tpm: 0 } }),
    });
    const settings = within(screen.getByTestId('key-grid'));
    expect(settings.getByText('Requests per minute')).toBeInTheDocument();
    expect(settings.getByText('Follows system default (120)')).toBeInTheDocument();
    expect(settings.queryByText('Tokens per minute')).toBeNull();
  });

  it('says "All lanes" and plain words for an unrestricted key', () => {
    render(KeyDetailPage, {
      data: pageData({ key: keyView({ allowed_lanes: null, allow_custom_model: true }) }),
    });
    const settings = within(screen.getByTestId('key-grid'));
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
    expect(today.getByTestId('today-errors').getAttribute('data-tone')).toBe('danger');
  });

  it('says so plainly, in one muted line, when the key has had no traffic today', () => {
    render(KeyDetailPage, { data: pageData({ todayUsage: null }) });
    const empty = screen.getByTestId('today-empty');
    expect(empty).toHaveTextContent('No requests from this key today.');
    expect(empty.className).not.toContain('empty-state');
    expect(screen.queryByTestId('today-requests')).toBeNull();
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

  const weeklyKey = () =>
    keyView({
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
    });

  it('keeps the weekly budget status: next reset and used / remaining', () => {
    render(KeyDetailPage, { data: pageData({ key: weeklyKey() }) });
    const budget = within(screen.getByTestId('key-budget'));
    expect(budget.getByText(/Next reset/)).toBeInTheDocument();
    expect(budget.getByText(/1 used, 1 remaining of 2/)).toBeInTheDocument();
    expect(budget.getByText('Over budget: reject requests')).toBeInTheDocument();
  });

  it('draws a budget bar under today when the key has a weekly budget, and none otherwise', () => {
    const { unmount } = render(KeyDetailPage, { data: pageData({ key: weeklyKey() }) });
    const bar = within(screen.getByTestId('today-budget'));
    expect(bar.getByRole('progressbar', { name: 'Budget' })).toHaveAttribute('aria-valuenow', '50');
    unmount();
    render(KeyDetailPage, { data: pageData() });
    expect(screen.queryByTestId('today-budget')).toBeNull();
  });
});

describe('key page: usage', () => {
  it('shows the headline numbers and the charts when the window has requests', () => {
    render(KeyDetailPage, { data: pageData() });
    expect(screen.getByTestId('stat-requests')).toHaveTextContent('42');
    expect(screen.getByTestId('stat-latency')).toHaveTextContent('1.5min');
    expect(screen.getByTestId('trend-card')).toBeInTheDocument();
    expect(screen.queryByTestId('key-usage-empty')).toBeNull();
  });

  it('shows ONE friendly empty state, not a wall of zeros, when the window has no requests', () => {
    render(KeyDetailPage, { data: pageData({ total: 0 }) });
    expect(screen.getByTestId('key-usage-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('stat-requests')).toBeNull();
    expect(screen.queryByTestId('trend-card')).toBeNull();
    // The period can still be changed from the empty state.
    expect(screen.getByTestId('range-30d')).toBeInTheDocument();
  });

  it('changing the period keeps the section the reader is on', async () => {
    setMockPage({ path: '/keys/k1?section=usage' });
    render(KeyDetailPage, { data: pageData({ filters: { section: 'usage' } }) });
    await fireEvent.click(screen.getByTestId('range-7d'));
    expect(goto).toHaveBeenLastCalledWith('?section=usage&range=7d', expect.anything());
  });
});

describe('key page: requests', () => {
  beforeEach(() => stubIntersection());

  it("lists this key's requests, scoped to the key and the window", async () => {
    render(KeyDetailPage, { data: pageData() });
    await screen.findByTestId('request-detail-link');
    const call = mocks.listRequests.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call).toMatchObject({ keyId: 'k1', page: 1, pageSize: 50 });
    expect(typeof call.start).toBe('number');
    expect(screen.getByTestId('key-requests-total')).toHaveTextContent('60');
  });

  it('opens a request carrying THIS section as `from`, so Back and prev/next stay on this key', async () => {
    render(KeyDetailPage, { data: pageData({ filters: { range: '7d' } }) });
    const link = await screen.findByTestId('request-detail-link');
    expect(link.getAttribute('href')).toBe(
      `/requests/tr_1?from=${encodeURIComponent('/keys/k1?section=requests&range=7d')}`,
    );
  });

  it('links to the global list for this key on the same window', () => {
    render(KeyDetailPage, { data: pageData({ filters: { range: '7d' } }) });
    expect(screen.getByTestId('view-all-requests')).toHaveAttribute(
      'href',
      '/requests?range=7d&key_id=k1',
    );
  });

  it('carries a custom date range into the global list', () => {
    render(KeyDetailPage, {
      data: pageData({ filters: { startDate: '2026-06-01', endDate: '2026-06-03' } }),
    });
    expect(screen.getByTestId('view-all-requests')).toHaveAttribute(
      'href',
      '/requests?start=2026-06-01&end=2026-06-03&key_id=k1',
    );
  });

  it('says so when the window has none', async () => {
    mocks.listRequests.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 50 });
    render(KeyDetailPage, { data: pageData() });
    expect(await screen.findByTestId('key-requests-empty')).toBeInTheDocument();
  });

  it('fetches nothing until the section comes near the screen', async () => {
    vi.unstubAllGlobals();
    mocks.listRequests.mockClear();
    render(KeyDetailPage, { data: pageData() });
    await new Promise((r) => setTimeout(r, 0));
    expect(mocks.listRequests).not.toHaveBeenCalled();
    expect(screen.queryByTestId('key-requests-empty')).toBeNull();
  });
});

describe('key page: memory', () => {
  it("summarises this key's memory and links to the memory page filtered to the key", async () => {
    render(KeyDetailPage, { data: pageData() });
    await waitFor(() =>
      expect(screen.getByTestId('memory-stat-facts')).toHaveTextContent(/8\s*facts/),
    );
    expect(screen.getByTestId('memory-stat-summary')).toHaveTextContent(/2\s*times/);
    expect(screen.getByTestId('memory-stat-conversations')).toHaveTextContent(/3\s*conversations/);
    expect(mocks.resolveKey).toHaveBeenCalledWith('k1');
    expect(mocks.getMemoryStats).toHaveBeenCalledWith({ accountId: 'acct_1' });
    expect(screen.getByTestId('open-memory')).toHaveAttribute('href', '/memory?key=k1');
  });

  it('keeps the link when the summary cannot be read', async () => {
    mocks.resolveKey.mockRejectedValue(new Error('boom'));
    render(KeyDetailPage, { data: pageData() });
    expect(await screen.findByTestId('key-memory-error')).toBeInTheDocument();
    expect(screen.getByTestId('open-memory')).toBeInTheDocument();
  });
});
