import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { invalidateAll } from '$app/navigation';
import type { RequestListItem } from '$lib/api/requests.js';
import type { DashboardStats } from '$lib/api/stats.js';
import type { TrendBucket } from '$lib/dashboard-chart.js';
import type { OverviewSources } from '$lib/overview-sources.js';
import type { RangeKey } from '$lib/requests-filters.js';
import { load } from './+page.js';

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
    getStats: vi.fn(),
    listRequests: vi.fn(),
  };
});

const EMPTY_STATS = mocks.emptyStats;

// LayerChart touches browser-only APIs and is expensive to import in jsdom. The
// component test uses an empty aggregate, so charts render empty states and these
// stubs are never instantiated.
vi.mock('layerchart', () => ({ AreaChart: () => {}, PieChart: () => {}, Tooltip: {} }));

import HomePage from './+page.svelte';

type HomeStats = {
  total: number;
  ok: number;
  errors: number;
  successRate: number | null;
  avgLatency: number | null;
  avgTps: number | null;
  totalCost: number | null;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheHitRate: number | null;
};

type HomePageData = {
  items: RequestListItem[];
  range: RangeKey;
  startDate?: string;
  endDate?: string;
  bucket: TrendBucket;
  stats: HomeStats;
  agg: DashboardStats;
  compare: Record<string, { pct: number | null; base: number }> | null;
  sources: Promise<OverviewSources>;
};

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// A working instance: accounts connected, a client key, traffic seen.
const HEALTHY_SOURCES: OverviewSources = {
  oauthAccounts: [{ healthy: true, schedulable: true, usageLimitedUntilMs: null }],
  keyAccounts: [],
  readyConnections: 0,
  keys: [],
  accounts: 1,
  userKeys: 1,
  requestsEver: 50,
};

function pageData(overrides: Partial<HomePageData> = {}): HomePageData {
  return {
    items: [],
    range: 'today',
    bucket: 'hour',
    stats: {
      total: 0,
      ok: 0,
      errors: 0,
      successRate: null,
      avgLatency: null,
      avgTps: null,
      totalCost: null,
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      cacheHitRate: null,
    },
    agg: EMPTY_STATS,
    compare: null,
    sources: Promise.resolve(HEALTHY_SOURCES),
    ...overrides,
  };
}

vi.mock('$lib/api/stats.js', () => ({
  EMPTY_STATS: mocks.emptyStats,
  getStats: (...args: unknown[]) => mocks.getStats(...args),
}));

vi.mock('$lib/api/requests.js', () => ({
  listRequests: (...args: unknown[]) => mocks.listRequests(...args),
}));

describe('home dashboard loader', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mocks.getStats.mockReset().mockResolvedValue(EMPTY_STATS);
    mocks.listRequests.mockReset().mockResolvedValue({ items: [] });
    vi.mocked(invalidateAll).mockClear();
  });

  it('renders a refresh control that reloads all dashboard data', async () => {
    render(HomePage, { data: pageData() });

    await fireEvent.click(screen.getByTestId('refresh-now'));

    expect(invalidateAll).toHaveBeenCalledTimes(1);
  });

  it('formats average latency in seconds', () => {
    const data = pageData();
    data.stats.avgLatency = 6911;

    render(HomePage, { data });

    expect(screen.getByText('6.9s')).toBeInTheDocument();
  });

  it('loads all-time stats with an explicit full-history window', async () => {
    const now = Date.UTC(2026, 5, 17, 12);
    vi.spyOn(Date, 'now').mockReturnValue(now);

    const result = (await load({ url: new URL('https://admin.test/?range=all') } as never)) as {
      range: string;
      bucket: string;
      compare: unknown;
    };

    expect(result.range).toBe('all');
    expect(result.bucket).toBe('day');
    // No vs-yesterday comparison outside the today view → single getStats call.
    expect(mocks.getStats).toHaveBeenCalledTimes(1);
    expect(result.compare).toBeNull();
    expect(mocks.getStats.mock.calls[0]?.[0]).toMatchObject({
      start: 0,
      end: now,
      bucket: 'day',
    });
  });

  // The today view also fetches yesterday's FULL-DAY aggregate and reports a
  // {pct, base} per card (base = the yesterday value, surfaced in the tooltip).
  function statsWith(totals: Partial<DashboardStats['totals']>): DashboardStats {
    return { ...EMPTY_STATS, totals: { ...EMPTY_STATS.totals, ...totals } };
  }

  it('starts current stats, recent requests, and comparison stats concurrently', async () => {
    const current = deferred<DashboardStats>();
    const recent = deferred<{ items: RequestListItem[] }>();
    const comparison = deferred<DashboardStats>();
    mocks.getStats
      .mockReset()
      .mockReturnValueOnce(current.promise)
      .mockReturnValueOnce(comparison.promise);
    mocks.listRequests.mockReset().mockReturnValueOnce(recent.promise);

    const loading = load({ url: new URL('https://admin.test/') } as never);
    const callsBeforeAnyReadSettles = {
      stats: mocks.getStats.mock.calls.length,
      requests: mocks.listRequests.mock.calls.length,
    };

    current.resolve(statsWith({ requests: 20 }));
    recent.resolve({ items: [] });
    comparison.resolve(statsWith({ requests: 10 }));
    await loading;

    expect(callsBeforeAnyReadSettles).toEqual({ stats: 2, requests: 1 });
  });

  it('computes vs-yesterday deltas (pct + baseline) on the today view', async () => {
    const now = Date.UTC(2026, 5, 17, 12);
    vi.spyOn(Date, 'now').mockReturnValue(now);
    mocks.getStats
      .mockReset()
      .mockResolvedValueOnce(
        statsWith({
          requests: 90,
          promptTokens: 200,
          completionTokens: 100,
          cachedTokens: 50,
          totalCostUsd: 30,
        }),
      ) // today
      .mockResolvedValueOnce(
        statsWith({
          requests: 30,
          promptTokens: 50,
          completionTokens: 25,
          cachedTokens: 10,
          totalCostUsd: 10,
        }),
      ); // yesterday, full day

    const result = (await load({ url: new URL('https://admin.test/') } as never)) as {
      range: string;
      compare: Record<string, { pct: number | null; base: number }> | null;
    };

    expect(result.range).toBe('today');
    expect(mocks.getStats).toHaveBeenCalledTimes(2); // today + yesterday-full-day
    expect(result.compare).toEqual({
      requests: { pct: 200, base: 30 }, // (90-30)/30
      totalTokens: { pct: 300, base: 75 }, // today 300 vs y 75
      inputTokens: { pct: 300, base: 50 },
      outputTokens: { pct: 300, base: 25 },
      cachedTokens: { pct: 400, base: 10 },
      totalCost: { pct: 200, base: 10 },
    });
  });

  it('computes vs-day-before deltas on the yesterday view (full day vs full day)', async () => {
    const now = Date.UTC(2026, 5, 17, 12);
    vi.spyOn(Date, 'now').mockReturnValue(now);
    mocks.getStats
      .mockReset()
      .mockResolvedValueOnce(
        statsWith({
          requests: 120,
          promptTokens: 400,
          completionTokens: 100,
          cachedTokens: 80,
          totalCostUsd: 40,
        }),
      ) // yesterday, full day (the headline aggregate)
      .mockResolvedValueOnce(
        statsWith({
          requests: 60,
          promptTokens: 200,
          completionTokens: 50,
          cachedTokens: 20,
          totalCostUsd: 20,
        }),
      ); // day before yesterday, full day (the baseline)

    const result = (await load({
      url: new URL('https://admin.test/?range=yesterday'),
    } as never)) as {
      range: string;
      compare: Record<string, { pct: number | null; base: number }> | null;
    };

    expect(result.range).toBe('yesterday');
    expect(mocks.getStats).toHaveBeenCalledTimes(2); // yesterday + day-before-yesterday
    expect(result.compare).toEqual({
      requests: { pct: 100, base: 60 }, // (120-60)/60
      totalTokens: { pct: 100, base: 250 }, // 500 vs 250
      inputTokens: { pct: 100, base: 200 },
      outputTokens: { pct: 100, base: 50 },
      cachedTokens: { pct: 300, base: 20 }, // (80-20)/20
      totalCost: { pct: 100, base: 20 },
    });
  });

  it('suppresses the whole delta set when yesterday had too little traffic', async () => {
    const now = Date.UTC(2026, 5, 17, 12);
    vi.spyOn(Date, 'now').mockReturnValue(now);
    mocks.getStats
      .mockReset()
      .mockResolvedValueOnce(statsWith({ requests: 90, promptTokens: 200 })) // today
      .mockResolvedValueOnce(statsWith({ requests: 9, promptTokens: 5 })); // yesterday: < 10 requests → too thin

    const result = (await load({ url: new URL('https://admin.test/') } as never)) as {
      compare: unknown;
    };
    expect(result.compare).toBeNull();
  });
});

describe('overview dashboard layout', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  function busy(overrides: Partial<HomeStats> = {}): HomePageData {
    const data = pageData();
    data.stats = {
      ...data.stats,
      total: 200,
      ok: 190,
      errors: 10,
      successRate: 95,
      avgLatency: 1200,
      avgTps: 41.5,
      totalCost: 3.2,
      totalTokens: 1500,
      inputTokens: 1000,
      outputTokens: 500,
      cachedTokens: 400,
      cacheHitRate: 40,
      ...overrides,
    };
    return data;
  }

  it('shows the six numbers as ONE flat strip, with ONE merged token stat', () => {
    const { container } = render(HomePage, { data: busy() });

    // One band, no tiles: the strip replaces the old boxed KPI cards.
    expect(container.querySelectorAll('[data-ui=stat-strip]')).toHaveLength(1);
    expect(container.querySelectorAll('.kpi, .card')).toHaveLength(0);
    for (const id of [
      'stat-requests',
      'stat-success',
      'stat-latency',
      'stat-avg-tps',
      'stat-spend',
      'stat-tokens',
    ]) {
      expect(screen.getByTestId(id).closest('[data-ui=stat-strip]'), id).not.toBeNull();
    }
    const tokens = screen.getByTestId('stat-tokens');
    expect(tokens).toHaveTextContent('1.5K');
    // Two short lines that fit a narrow cell; the full wording is the hover text.
    expect(tokens).toHaveTextContent('In 1K · Out 500');
    expect(tokens).toHaveTextContent('Cached 400 (40%)');
    expect(within(tokens).getByText(/Cached 400/)).toHaveAttribute(
      'title',
      expect.stringContaining('Hit rate: 40%'),
    );
    // The speed keeps its unit beside the number, and the success rate its error count.
    expect(screen.getByTestId('stat-avg-tps')).toHaveTextContent('41.5');
    expect(screen.getByTestId('stat-avg-tps')).toHaveTextContent('tok/s');
    expect(screen.getByTestId('stat-success')).toHaveTextContent('95%');
    expect(screen.getByTestId('stat-success')).toHaveTextContent('Errors: 10');
  });

  it('keeps the day-over-day deltas, with the baseline as the hover text', () => {
    const data = busy();
    data.compare = {
      requests: { pct: 32, base: 150 },
      totalCost: { pct: -8, base: 3.5 },
      totalTokens: { pct: null, base: 0 },
    };
    render(HomePage, { data });

    const requests = screen.getByTestId('stat-requests');
    const up = within(requests).getByText(/32%/);
    // Short on the card; the baseline and the exact comparison are the hover text.
    expect(up).toHaveTextContent(/^32% vs yesterday$/);
    expect(up).toHaveAttribute('data-trend', 'up');
    expect(up).toHaveAttribute('title', "Yesterday: 150 · vs yesterday's full day");
    expect(within(screen.getByTestId('stat-spend')).getByText(/8%/)).toHaveAttribute(
      'data-trend',
      'down',
    );
    // no baseline → no delta line
    expect(within(screen.getByTestId('stat-tokens')).queryByText(/vs yesterday/)).toBeNull();
  });

  it('puts the window and the refresh control in the page header', () => {
    render(HomePage, { data: busy() });

    const actions = screen.getByTestId('page-header-actions');
    expect(within(actions).getByTestId('range-today')).toBeInTheDocument();
    expect(within(actions).getByTestId('range-custom')).toBeInTheDocument();
    expect(within(actions).getByTestId('refresh-now')).toBeInTheDocument();
  });

  it('links the error count to the failed requests of the same window', () => {
    render(HomePage, { data: busy({}) });

    const href = screen.getByTestId('stat-errors-link').getAttribute('href') ?? '';
    expect(href).toContain('/requests');
    expect(href).toContain('status=error');
  });

  it('opens "view all" on the same window without page params', () => {
    render(HomePage, { data: { ...busy(), range: '7d' } });

    const href = screen.getByRole('link', { name: /View all/ }).getAttribute('href') ?? '';
    expect(href).toContain('range=7d');
    expect(href).not.toContain('page');
  });

  it('puts the attention strip before the KPI row, with each item a link', async () => {
    const sources: OverviewSources = {
      ...HEALTHY_SOURCES,
      oauthAccounts: [{ healthy: false, schedulable: true, usageLimitedUntilMs: null }],
    };
    render(HomePage, { data: { ...busy(), sources: Promise.resolve(sources) } });

    const accounts = await screen.findByTestId('attention-accounts');
    expect(accounts.getAttribute('href')).toContain('/providers?status=attention');
    const errors = screen.getByTestId('attention-errors');
    expect(errors.getAttribute('href')).toContain('status=error');
    const strip = screen.getByTestId('attention-strip');
    const kpi = screen.getByTestId('stat-tokens');
    expect(strip.compareDocumentPosition(kpi) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows one quiet line when everything is fine', async () => {
    render(HomePage, {
      data: { ...busy({ errors: 0, ok: 200, successRate: 100 }) },
    });

    const calm = await screen.findByTestId('attention-calm');
    expect(calm).toHaveTextContent('All good');
    expect(screen.queryByTestId('attention-strip')).toBeNull();
  });

  it('shows nothing in the strip when every source failed to load', async () => {
    const dead: OverviewSources = {
      oauthAccounts: null,
      keyAccounts: null,
      readyConnections: null,
      keys: null,
      accounts: null,
      userKeys: null,
      requestsEver: null,
    };
    render(HomePage, { data: { ...busy({ errors: 0 }), sources: Promise.resolve(dead) } });

    await screen.findByTestId('stat-tokens');
    expect(screen.queryByTestId('attention-calm')).toBeNull();
    expect(screen.queryByTestId('attention-strip')).toBeNull();
    expect(screen.queryByTestId('onboarding')).toBeNull();
  });

  it('shows the onboarding checklist on a fresh instance and hides it when all is done', async () => {
    const fresh: OverviewSources = {
      oauthAccounts: [],
      keyAccounts: [],
      readyConnections: 0,
      keys: [],
      accounts: 0,
      userKeys: 0,
      requestsEver: 0,
    };
    const first = render(HomePage, { data: { ...pageData(), sources: Promise.resolve(fresh) } });

    expect(await screen.findByTestId('onboarding')).toBeInTheDocument();
    expect(screen.getByTestId('onboarding-client').getAttribute('href')).toContain(
      '/keys?connect=1',
    );
    expect(screen.getByTestId('onboarding-provider').getAttribute('href')).toContain('/providers');
    first.unmount();

    render(HomePage, { data: busy({ errors: 0 }) });
    await screen.findByTestId('attention-calm');
    expect(screen.queryByTestId('onboarding')).toBeNull();
  });

  it('remembers that the lanes step was opened', async () => {
    const fresh: OverviewSources = {
      oauthAccounts: [],
      keyAccounts: [],
      readyConnections: 0,
      keys: [],
      accounts: 0,
      userKeys: 0,
      requestsEver: 0,
    };
    render(HomePage, { data: { ...pageData(), sources: Promise.resolve(fresh) } });
    const step = await screen.findByTestId('onboarding-lanes');
    expect(step).toHaveAttribute('data-done', 'false');
    step.addEventListener('click', (e) => e.preventDefault()); // jsdom cannot navigate

    await fireEvent.click(step);

    expect(localStorage.getItem('helm_admin_onboarding_lanes_visited')).toBe('1');
    expect(screen.getByTestId('onboarding-lanes')).toHaveAttribute('data-done', 'true');
  });

  it('marks a finished step with its tick, never by striking out the title', async () => {
    const noProvider: OverviewSources = { ...HEALTHY_SOURCES, accounts: 0 };
    render(HomePage, { data: { ...pageData(), sources: Promise.resolve(noProvider) } });
    const step = await screen.findByTestId('onboarding-key');
    expect(step).toHaveAttribute('data-done', 'true');
    expect(step).toHaveTextContent('✓');
    expect(step.querySelector('[class*="line-through"]')).toBeNull();
  });

  function withModels(count: number): HomePageData {
    const data = busy();
    data.agg = {
      ...EMPTY_STATS,
      series: [
        {
          bucketStartMs: 1000,
          requests: 1,
          promptTokens: 10,
          completionTokens: 5,
          cachedTokens: 1,
          cacheCreationTokens: 0,
          costUsd: 0.1,
        },
      ],
      byModel: Array.from({ length: count }, (_, i) => ({
        servedModel: `model-${i}`,
        totalTokens: 1000 - i * 100,
        costUsd: 0.5,
      })) as unknown as DashboardStats['byModel'],
    };
    return data;
  }

  it('lists the top models as ranked bars and folds the rest into Other', () => {
    render(HomePage, { data: withModels(7) });

    expect(screen.getByTestId('token-trend')).toBeInTheDocument();
    const rows = screen.getAllByTestId('model-share-row');
    expect(rows).toHaveLength(6);
    expect(rows[0]).toHaveTextContent('model-0');
    expect(rows[0]).toHaveTextContent('1K');
    expect(rows[5]).toHaveTextContent('Other');
  });

  it('puts the donut beside the list, and every row carries its slice colour', () => {
    render(HomePage, { data: withModels(7) });

    const section = screen.getByTestId('model-share-card');
    expect(within(section).getByTestId('model-donut')).toBeInTheDocument();
    const dots = screen.getAllByTestId('model-share-dot') as HTMLElement[];
    expect(dots).toHaveLength(6);
    expect(dots.map((d) => d.style.backgroundColor)).toEqual([
      'var(--chart-1)',
      'var(--chart-2)',
      'var(--chart-3)',
      'var(--chart-4)',
      'var(--chart-5)',
      'var(--chart-other)',
    ]);
  });

  it('lays the trend (8 of 12 columns) beside tokens by model (4) on one card grid', () => {
    render(HomePage, { data: withModels(7) });

    const grid = screen.getByTestId('overview-grid');
    expect(grid).toHaveAttribute('data-ui', 'card-grid');
    const trend = screen.getByTestId('trend-card');
    const share = screen.getByTestId('model-share-card');
    expect(trend.parentElement).toBe(share.parentElement);
    expect(trend).toHaveAttribute('data-ui', 'card');
    // stacked first (12 columns each), side by side once the page is 64rem wide
    expect(trend.style.getPropertyValue('--span')).toBe('12');
    expect(trend.style.getPropertyValue('--span-lg')).toBe('8');
    expect(share.style.getPropertyValue('--span')).toBe('12');
    expect(share.style.getPropertyValue('--span-lg')).toBe('4');
    expect(trend.compareDocumentPosition(share) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('is a canvas page: the numbers are ONE card holding the strip of cells', () => {
    const { container } = render(HomePage, { data: busy() });

    expect(container.querySelector('[data-ui=page]')).toHaveAttribute('data-canvas', 'true');
    const card = screen.getByTestId('overview-stats-card');
    expect(card).toHaveAttribute('data-ui', 'card');
    expect(within(card).getByTestId('overview-stats')).toHaveAttribute('data-variant', 'cells');
    expect(within(card).getAllByTestId(/^stat-/).length).toBeGreaterThanOrEqual(6);
  });

  it('shows no donut when no model used any tokens', () => {
    render(HomePage, { data: withModels(0) });

    expect(screen.queryByTestId('model-donut')).toBeNull();
    expect(screen.queryAllByTestId('model-share-row')).toHaveLength(0);
  });

  it('expands the models behind Other in place, and folds them back', async () => {
    render(HomePage, { data: withModels(8) });

    const toggle = screen.getByTestId('model-share-toggle');
    expect(toggle).toHaveTextContent('Show 3 more models');
    await fireEvent.click(toggle);
    const names = screen.getAllByTestId('model-share-name').map((n) => n.textContent);
    expect(names).toEqual(Array.from({ length: 8 }, (_, i) => `model-${i}`));
    await fireEvent.click(toggle);
    expect(screen.getAllByTestId('model-share-row')).toHaveLength(6);
  });

  it('has no trend legend inside the chart: it sits on the section heading line', () => {
    render(HomePage, { data: withModels(2) });

    const heading = screen.getByTestId('trend-card').querySelector('header');
    expect(heading).not.toBeNull();
    expect(heading).toHaveTextContent('Input tokens');
    expect(heading).toHaveTextContent('Cached tokens');
    expect(heading).toHaveTextContent('Output tokens');
  });

  it('puts the recent requests full width below the charts, never in a side rail', () => {
    const { container } = render(HomePage, { data: busy() });

    const recent = screen.getByTestId('recent-requests');
    const trend = screen.getByTestId('trend-card');
    expect(trend.compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // On the same grid as the charts, and it takes the whole row (no side rail).
    const root = container.firstElementChild as HTMLElement;
    expect(recent.parentElement).toBe(trend.parentElement);
    expect(recent.style.getPropertyValue('--span')).toBe('12');
    expect(recent.style.getPropertyValue('--span-lg')).toBe('');
    expect(root.innerHTML).not.toMatch(/min-\[140rem\]/);
  });

  it('keeps the page root free of a width cap and offers an icon-only refresh on phones', () => {
    const { container } = render(HomePage, { data: busy() });

    const root = container.firstElementChild as HTMLElement;
    expect(root.className).not.toMatch(/max-w-|mx-auto/);
    expect(screen.getByTestId('refresh-now').querySelector('.max-sm\\:sr-only')).not.toBeNull();
  });
});
