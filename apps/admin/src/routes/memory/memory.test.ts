import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { chooseValue, readOptions } from '$lib/test/select';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiKeyView } from '$lib/api/keys.js';
import type { Fact, MemoryScope, MemoryStats, Reflection } from '$lib/api/memory.js';
import { goto } from '$app/navigation';
import { resetMockPage, setMockPage } from '$lib/test/app-stores.mock';
import MemoryPage from './+page.svelte';

// The page consumes scopes + keys from `load` (mocked via the `data` prop) and
// reads facts/reflections through the memory API client (mocked). It is a pure
// consumer of /admin/api/memory/* (Principle 1) — this test asserts the two-tab
// shell renders and a selected scope drives the facts/reflections tables.

const listFacts = vi.fn();
const listReflections = vi.fn();
const listScopes = vi.fn();
const listKeys = vi.fn();
const getMemoryStats = vi.fn();
const resolveKey = vi.fn();
const createFact = vi.fn();
const updateFact = vi.fn();
const updateReflection = vi.fn();
const deleteFact = vi.fn();
const deleteReflection = vi.fn();
vi.mock('$lib/api/memory.js', () => ({
  getMemoryStats: (...args: unknown[]) => getMemoryStats(...args),
  listFacts: (...args: unknown[]) => listFacts(...args),
  listReflections: (...args: unknown[]) => listReflections(...args),
  listScopes: (...args: unknown[]) => listScopes(...args),
  resolveKey: (...args: unknown[]) => resolveKey(...args),
  createFact: (...args: unknown[]) => createFact(...args),
  updateFact: (...args: unknown[]) => updateFact(...args),
  updateReflection: (...args: unknown[]) => updateReflection(...args),
  deleteFact: (...args: unknown[]) => deleteFact(...args),
  deleteReflection: (...args: unknown[]) => deleteReflection(...args),
}));
vi.mock('$lib/api/keys.js', () => ({
  listKeys: (...args: unknown[]) => listKeys(...args),
}));

function scope(overrides: Partial<MemoryScope> = {}): MemoryScope {
  return {
    accountId: 'acct',
    projectId: 'proj-a',
    resourceId: null,
    threadId: null,
    factCount: 2,
    reflectionCount: 1,
    lastUpdated: '2026-06-18T10:00:00.000Z',
    ...overrides,
  };
}

function fact(id: string, overrides: Partial<Fact> = {}): Fact {
  return {
    id,
    ownerId: 'acct',
    projectId: 'proj-a',
    resourceId: null,
    threadId: null,
    subjectKey: 'favorite_color',
    factText: 'User prefers blue',
    contentHash: 'hash',
    importance: 0.6,
    referenceCount: 0,
    referencedAt: null,
    validFrom: '2026-06-01T00:00:00.000Z',
    invalidAt: null,
    expiredAt: null,
    status: 'active',
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-10T00:00:00.000Z',
    ...overrides,
  };
}

function reflection(id: string, overrides: Partial<Reflection> = {}): Reflection {
  return {
    id,
    projectId: 'proj-a',
    resourceId: null,
    threadId: null,
    reflectionText: 'The user is a backend engineer working on a gateway.',
    version: 3,
    tokenEstimate: 12,
    updatedAt: '2026-06-10T00:00:00.000Z',
    referencedAt: null,
    referenceCount: 0,
    status: 'active',
    ...overrides,
  };
}

function key(keyId: string, overrides: Partial<ApiKeyView> = {}): ApiKeyView {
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
    memory_mode: 'inject' as const,
    memory_project_id: 'proj-a',
    memory_thread_source: 'auto' as const,
    request_content_mode: null,
    max_reasoning_effort: null,
    ...overrides,
  };
}

function stats(overrides: Partial<MemoryStats> = {}): MemoryStats {
  return {
    generatedAt: '2026-07-04T03:40:00.000Z',
    scope: {},
    storage: {
      threads: 50,
      messages: 1249,
      observations: 19,
      facts: 0,
      activeFacts: 0,
      reflections: 0,
      activeReflections: 0,
    },
    queue: {
      pending: 29,
      running: 3,
      done: 19,
      failed: 0,
      open: 32,
      staleRunning: 0,
      oldestPendingAt: '2026-07-04T03:34:25.000Z',
      oldestRunningAt: '2026-07-04T03:38:14.000Z',
      newestDoneAt: '2026-07-04T03:39:20.000Z',
      newestFailedAt: null,
      byType: [
        { type: 'observer', status: 'pending', count: 29 },
        { type: 'observer', status: 'running', count: 3 },
      ],
    },
    activity: {
      lastMessageAt: '2026-07-04T03:20:00.000Z',
      lastObservationAt: '2026-07-04T03:39:20.000Z',
      lastFactUpdatedAt: null,
      lastReflectionUpdatedAt: null,
    },
    ...overrides,
  };
}

function renderPage(scopes: MemoryScope[], keys: ApiKeyView[] = [key('k1')]) {
  listKeys.mockResolvedValue(keys);
  return render(MemoryPage, {
    data: { scopePage: { rows: scopes, total: scopes.length }, initialStats: stats() },
  });
}

describe('memory page', () => {
  beforeEach(() => {
    localStorage.clear();
    resetMockPage();
    vi.mocked(goto).mockReset();
    listFacts.mockReset();
    listReflections.mockReset();
    listScopes.mockReset();
    listKeys.mockReset();
    getMemoryStats.mockReset();
    resolveKey.mockReset();
    createFact.mockReset();
    updateFact.mockReset();
    updateReflection.mockReset();
    deleteFact.mockReset();
    deleteReflection.mockReset();
    listFacts.mockResolvedValue({ rows: [fact('f1'), fact('f2')], total: 2 });
    listReflections.mockResolvedValue({ rows: [reflection('r1')], total: 1 });
    listScopes.mockResolvedValue({ rows: [], total: 0 });
    listKeys.mockResolvedValue([key('k1')]);
    getMemoryStats.mockResolvedValue(stats());
    resolveKey.mockResolvedValue({ key_id: 'k1', accountId: 'acct', projectId: 'proj-a' });
  });

  it('renders both tabs and the By Scope table of scopes', () => {
    renderPage([scope(), scope({ projectId: 'proj-b', factCount: 1, reflectionCount: 0 })]);
    expect(screen.getByTestId('memory-stats')).toBeInTheDocument();
    expect(within(screen.getByTestId('memory-status-summary')).getByText('32')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /by scope/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /by key/i })).toBeInTheDocument();
    // The By Scope tab is active by default: scope rows are listed.
    expect(screen.getAllByTestId('scope-row')).toHaveLength(2);
    expect(screen.getByText('proj-a')).toBeInTheDocument();
    expect(screen.getByText('proj-b')).toBeInTheDocument();
  });

  it('uses the shared refresh control for memory status reloads and cadence selection', async () => {
    renderPage([scope()]);

    expect(screen.getByTestId('refresh-control')).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId('refresh-now'));
    await waitFor(() => expect(getMemoryStats).toHaveBeenCalledWith({}));

    await fireEvent.click(screen.getByTestId('refresh-toggle'));
    expect(screen.getByTestId('refresh-menu')).toBeInTheDocument();
    expect(screen.getByTestId('refresh-interval-30')).toBeInTheDocument();
  });

  it('selecting a scope loads and renders the facts and reflections tables', async () => {
    renderPage([scope()]);
    await fireEvent.click(screen.getAllByTestId('scope-row')[0]);

    await waitFor(() => expect(listFacts).toHaveBeenCalled());
    expect(listReflections).toHaveBeenCalled();
    expect(getMemoryStats).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'acct', projectId: 'proj-a' }),
    );

    // Facts table renders a row per fact with its text.
    await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
    expect(screen.getAllByText('User prefers blue').length).toBeGreaterThan(0);

    // Reflections table renders too.
    expect(screen.getByTestId('reflection-row')).toBeInTheDocument();
    expect(
      screen.getByText('The user is a backend engineer working on a gateway.'),
    ).toBeInTheDocument();
  });

  it('switching to the By Key tab lists the keys as rows and resolves a scope on click', async () => {
    renderPage([scope()], [key('k1', { name: 'Prod backend' })]);
    expect(listKeys).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByRole('tab', { name: /by key/i }));

    await waitFor(() => expect(screen.getAllByTestId('key-row')).toHaveLength(1));
    expect(listKeys).toHaveBeenCalledTimes(1);
    const row = screen.getByTestId('key-row');
    expect(row).toHaveTextContent('Prod backend');
    expect(row).toHaveTextContent('helm_live_k1');

    await fireEvent.click(row);
    await waitFor(() => expect(resolveKey).toHaveBeenCalledWith('k1'));
    // Resolving the key loads that account/project scope's facts.
    await waitFor(() => expect(listFacts).toHaveBeenCalled());
    await waitFor(() =>
      expect(getMemoryStats).toHaveBeenCalledWith(
        expect.objectContaining({ accountId: 'acct', projectId: 'proj-a' }),
      ),
    );
    await waitFor(() => expect(screen.getAllByTestId('fact-row').length).toBeGreaterThan(0));
    expect(screen.getByTestId('key-row')).toHaveAttribute('aria-current', 'true');
  });

  it('delete on an ACTIVE reflection warns it is a soft-delete (archive)', async () => {
    renderPage([scope()]);
    await fireEvent.click(screen.getAllByTestId('scope-row')[0]);
    await waitFor(() => expect(screen.getByTestId('reflection-row')).toBeInTheDocument());
    const row = screen.getByTestId('reflection-row');
    await fireEvent.click(within(row).getByRole('button', { name: /^delete$/i }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/soft-deleted \(archived\)/i)).toBeInTheDocument();
  });

  it('delete on an ARCHIVED reflection warns it is permanent and purges it', async () => {
    listReflections.mockResolvedValue({
      rows: [reflection('r1', { status: 'archived' })],
      total: 1,
    });
    deleteReflection.mockResolvedValue(undefined);
    renderPage([scope()]);
    await fireEvent.click(screen.getAllByTestId('scope-row')[0]);
    await waitFor(() => expect(screen.getByTestId('reflection-row')).toBeInTheDocument());
    const row = screen.getByTestId('reflection-row');
    await fireEvent.click(within(row).getByRole('button', { name: /^delete$/i }));
    const dialog = screen.getByRole('dialog');
    // Archived rows get the permanent-delete copy, not the soft-delete copy.
    expect(within(dialog).getByText(/already archived/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/permanently/i)).toBeInTheDocument();
    await fireEvent.click(within(dialog).getByRole('button', { name: /^delete$/i }));
    await waitFor(() => expect(deleteReflection).toHaveBeenCalledWith('r1'));
  });

  it('shows an empty state when there are no scopes', () => {
    renderPage([]);
    expect(screen.getByText(/no memory yet/i)).toBeInTheDocument();
  });

  it('deep link (initialKeyId) lands on the By Key tab pre-selected and loads that key', async () => {
    render(MemoryPage, {
      data: {
        scopePage: { rows: [scope()], total: 1 },
        initialKeyId: 'k1',
      },
    });
    // Opens on By Key (not the default By Scope) with the key resolved + facts loaded.
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /by key/i }).getAttribute('aria-selected')).toBe(
        'true',
      ),
    );
    await waitFor(() => expect(resolveKey).toHaveBeenCalledWith('k1'));
    await waitFor(() => expect(listFacts).toHaveBeenCalled());
  });

  it('surfaces an unknown deep-linked key as an error', async () => {
    resolveKey.mockRejectedValue(new Error('key not found'));
    render(MemoryPage, {
      data: { scopePage: { rows: [scope()], total: 1 }, initialKeyId: 'ghost' },
    });
    await waitFor(() => expect(resolveKey).toHaveBeenCalledWith('ghost'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('key not found'));
  });

  it('paginates scopes on demand', async () => {
    listScopes.mockResolvedValue({ rows: [scope({ projectId: 'proj-b' })], total: 51 });
    render(MemoryPage, {
      data: { scopePage: { rows: [scope()], total: 51 }, initialStats: stats() },
    });

    await fireEvent.click(screen.getByTestId('scope-pager-next'));
    await waitFor(() => expect(listScopes).toHaveBeenCalledWith({ limit: 50, offset: 50 }));
    await waitFor(() => expect(screen.getByText('proj-b')).toBeInTheDocument());
  });

  it('renders Reflections ABOVE Facts (the overview comes first)', async () => {
    renderPage([scope()]);
    await fireEvent.click(screen.getAllByTestId('scope-row')[0]);
    await waitFor(() => expect(screen.getByTestId('reflection-row')).toBeInTheDocument());
    // The reflection card must appear earlier in the DOM than the first fact row.
    const reflectionEl = screen.getByText('The user is a backend engineer working on a gateway.');
    const factEl = screen.getAllByText('User prefers blue')[0];
    expect(reflectionEl.compareDocumentPosition(factEl)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('exposes a Superseded status option that filters facts to status=superseded', async () => {
    renderPage([scope()]);
    await fireEvent.click(screen.getAllByTestId('scope-row')[0]);
    await waitFor(() => expect(screen.getAllByTestId('fact-row').length).toBe(2));
    const statusSelect = screen.getByLabelText(/fact status filter/i);
    expect((await readOptions(statusSelect)).map((o) => o.label.toLowerCase())).toContain(
      'superseded',
    );
    listFacts.mockClear();
    await chooseValue(statusSelect, 'superseded');
    await waitFor(() =>
      expect(listFacts).toHaveBeenCalledWith(expect.objectContaining({ status: 'superseded' })),
    );
  });

  it('paginates facts: Next requests the next page offset', async () => {
    // 30 facts total over a page size of 25 → a second page exists.
    listFacts.mockResolvedValue({ rows: [fact('f1'), fact('f2')], total: 30 });
    renderPage([scope()]);
    await fireEvent.click(screen.getAllByTestId('scope-row')[0]);
    await waitFor(() => expect(screen.getByTestId('pager-status')).toBeInTheDocument());
    listFacts.mockClear();
    await fireEvent.click(screen.getByTestId('pager-next'));
    await waitFor(() =>
      expect(listFacts).toHaveBeenCalledWith(expect.objectContaining({ offset: 25, limit: 25 })),
    );
  });

  it('searching facts re-queries with the search term from page 1', async () => {
    renderPage([scope()]);
    await fireEvent.click(screen.getAllByTestId('scope-row')[0]);
    await waitFor(() => expect(screen.getAllByTestId('fact-row').length).toBe(2));
    listFacts.mockClear();
    await fireEvent.input(screen.getByLabelText(/search facts/i), { target: { value: 'blue' } });
    await fireEvent.click(screen.getByRole('button', { name: /^search$/i }));
    await waitFor(() =>
      expect(listFacts).toHaveBeenCalledWith(
        expect.objectContaining({ search: 'blue', offset: 0 }),
      ),
    );
  });

  it('Add fact opens the dialog and creates a fact in the selected scope', async () => {
    createFact.mockResolvedValue({
      fact: fact('new'),
      added: ['new'],
      resurrected: [],
      superseded: [],
      deduped: false,
    });
    renderPage([scope()]);
    await fireEvent.click(screen.getAllByTestId('scope-row')[0]);
    await waitFor(() => expect(screen.getByTestId('add-fact')).toBeInTheDocument());
    await fireEvent.click(screen.getByTestId('add-fact'));
    const dialog = screen.getByRole('dialog');
    await fireEvent.input(within(dialog).getByLabelText(/^subject$/i), {
      target: { value: 'pet' },
    });
    await fireEvent.input(within(dialog).getByLabelText(/^fact text$/i), {
      target: { value: 'Has a cat named Cola.' },
    });
    await fireEvent.click(within(dialog).getByRole('button', { name: /^add fact$/i }));
    await waitFor(() =>
      expect(createFact).toHaveBeenCalledWith(
        expect.objectContaining({
          accountId: 'acct',
          projectId: 'proj-a',
          subjectText: 'pet',
          factText: 'Has a cat named Cola.',
        }),
      ),
    );
  });

  it('folds the status block into a one-line summary until it is expanded', async () => {
    renderPage([scope()]);
    const summary = screen.getByTestId('memory-status-summary');
    // Queue, wait and last activity are all on the one line.
    expect(summary).toHaveTextContent(/queue\s*32/i);
    expect(summary).toHaveTextContent(/lag\s*5m/i);
    expect(summary).toHaveTextContent(/last activity/i);
    expect(summary.querySelector('[data-health="ok"]')).not.toBeNull();
    // The detail cards stay hidden.
    expect(screen.queryByText(/jobs by type/i)).toBeNull();
    expect(screen.queryByText(/29 pending/i)).toBeNull();

    const toggle = screen.getByTestId('memory-status-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/29 pending/i)).toBeInTheDocument();
    expect(screen.getByText(/jobs by type/i)).toBeInTheDocument();
    expect(localStorage.getItem('helm.memory.status-open')).toBe('1');
  });

  it('opens expanded when the operator left it expanded last time', () => {
    localStorage.setItem('helm.memory.status-open', '1');
    renderPage([scope()]);
    expect(screen.getByTestId('memory-status-toggle')).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/29 pending/i)).toBeInTheDocument();
  });

  it('puts the selected scope in the URL', async () => {
    renderPage([scope()]);
    await fireEvent.click(screen.getAllByTestId('scope-row')[0]);
    expect(goto).toHaveBeenCalledWith('?scope=acct%7Cproj-a%7C%7C', expect.anything());
  });

  it('puts the By Key view and the chosen key in the URL', async () => {
    renderPage([scope()], [key('k1', { name: 'Prod backend' })]);
    await fireEvent.click(screen.getByRole('tab', { name: /by key/i }));
    expect(goto).toHaveBeenLastCalledWith('?view=key', expect.anything());
    await fireEvent.click(await screen.findByTestId('key-row'));
    expect(goto).toHaveBeenLastCalledWith('?view=key&key=k1', expect.anything());
  });

  it('restores the selected scope from the URL on load', async () => {
    setMockPage({ path: '/memory?scope=acct%7Cproj-a%7C%7C' });
    renderPage([scope()]);
    await waitFor(() =>
      expect(listFacts).toHaveBeenCalledWith(
        expect.objectContaining({ accountId: 'acct', projectId: 'proj-a' }),
      ),
    );
    await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
    // A load from the URL does not push the same URL again.
    expect(goto).not.toHaveBeenCalled();
  });

  it('restores the By Key view and key from the URL on load', async () => {
    setMockPage({ path: '/memory?view=key&key=k1' });
    renderPage([scope()]);
    await waitFor(() => expect(resolveKey).toHaveBeenCalledWith('k1'));
    expect(screen.getByRole('tab', { name: /by key/i }).getAttribute('aria-selected')).toBe('true');
  });

  it('follows back and forward: a URL change that did not come from a click is applied', async () => {
    renderPage([scope()]);
    expect(screen.getByRole('tab', { name: /by scope/i }).getAttribute('aria-selected')).toBe(
      'true',
    );
    setMockPage({ path: '/memory?view=key&key=k1' });
    await waitFor(() => expect(resolveKey).toHaveBeenCalledWith('k1'));
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /by key/i }).getAttribute('aria-selected')).toBe(
        'true',
      ),
    );
  });

  it('keeps a detail pane next to the list, with a hint until something is selected', async () => {
    renderPage([scope()]);
    expect(screen.getByTestId('memory-layout')).toBeInTheDocument();
    expect(screen.getByTestId('memory-master')).toContainElement(
      screen.getAllByTestId('scope-row')[0],
    );
    expect(screen.getByTestId('memory-detail-empty')).toBeInTheDocument();
    await fireEvent.click(screen.getAllByTestId('scope-row')[0]);
    await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
    expect(screen.getByTestId('memory-detail')).toContainElement(
      screen.getAllByTestId('fact-row')[0],
    );
    expect(screen.queryByTestId('memory-detail-empty')).toBeNull();
  });

  it('keeps the Connect via MCP button in the header', () => {
    renderPage([scope()]);
    expect(screen.getByRole('button', { name: /connect via mcp/i })).toBeInTheDocument();
  });

  it('shows each scope as a compact row: the path without empty levels, then counts and date', () => {
    renderPage([
      scope({
        projectId: 'ww',
        resourceId: 'repo-api',
        threadId: 'thread-9f2a',
        factCount: 12,
        reflectionCount: 2,
      }),
      scope({
        projectId: 'personal',
        resourceId: null,
        threadId: null,
        factCount: 1,
        reflectionCount: 0,
      }),
      scope({ projectId: null, resourceId: null, threadId: null }),
    ]);
    const rows = screen.getAllByTestId('scope-row');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent(/^ww · repo-api · thread-9f2a/);
    expect(rows[0]).toHaveTextContent('12 facts · 2 reflections ·');
    expect(rows[1]).toHaveTextContent(/^personal\s*1 facts/);
    expect(rows[1].textContent).not.toContain('—');
    expect(rows[2]).toHaveTextContent(/^Whole account/);
    // No generic label/value card and no separate View button: the row is the control.
    expect(screen.queryByRole('button', { name: /^view$/i })).toBeNull();
    expect(screen.queryByText(/^Resource$/)).toBeNull();
  });

  it('opens a scope from a click anywhere on its row and marks it as the current one', async () => {
    renderPage([scope(), scope({ projectId: 'proj-b' })]);
    const rows = screen.getAllByTestId('scope-row');
    expect(rows[0]).not.toHaveAttribute('aria-current');
    await fireEvent.click(within(rows[0]).getByText(/facts/));
    await waitFor(() => expect(listFacts).toHaveBeenCalled());
    expect(screen.getAllByTestId('scope-row')[0]).toHaveAttribute('aria-current', 'true');
    expect(screen.getAllByTestId('scope-row')[1]).not.toHaveAttribute('aria-current');
  });
});
