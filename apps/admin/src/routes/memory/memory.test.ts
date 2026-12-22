import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { chooseValue, readOptions } from '$lib/test/select';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiKeyView } from '$lib/api/keys.js';
import type { Fact, MemoryScope, MemoryStats, Reflection } from '$lib/api/memory.js';
import { goto } from '$app/navigation';
import { resetMockPage, setMockPage } from '$lib/test/app-stores.mock';
import MemoryPage from './+page.svelte';

// The page is a drill-down with two levels, both in the URL (no list | detail panes):
//   /memory                 the list, on the Scope tab or (?tab=key) the Key tab
//   /memory?scope=… | ?key=…  one record page: summary on top, remembered facts below
// It reads the first scope page from `load` (the `data` prop) and everything else through
// the memory API client (mocked). The URL drives the view, so a test stands on a URL with
// `setMockPage`; a click only has to ask `goto` for the next URL. It is a pure consumer of
// /admin/api/memory/* (Principle 1).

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

const SCOPE_URL = '/memory?scope=acct%7Cproj-a%7C%7C';

type Observer = (entries: Array<{ isIntersecting: boolean }>) => void;
let observers: Observer[] = [];
/** The viewport reaches the end of the list: every infinite-scroll sentinel fires. */
function scrollToEnd(): void {
  for (const observer of observers) observer([{ isIntersecting: true }]);
}

describe('memory page', () => {
  beforeEach(() => {
    localStorage.clear();
    resetMockPage();
    observers = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: Observer) {
          observers.push(cb);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    // The Toolbar measures itself; jsdom has no ResizeObserver.
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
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
  afterEach(() => vi.unstubAllGlobals());

  describe('level 1: the list', () => {
    it('shows the scopes as a table: path, facts, reflections, last update; the row is a link', () => {
      renderPage([
        scope({ projectId: 'ww', resourceId: 'repo-api', threadId: 'thread-9f2a', factCount: 12 }),
        scope({ projectId: 'personal', factCount: 10294, reflectionCount: 6426 }),
        scope({ projectId: null, resourceId: null, threadId: null }),
      ]);
      expect(screen.getAllByRole('columnheader').map((th) => th.textContent?.trim())).toEqual([
        'Scope',
        'Facts',
        'Reflections',
        'Last updated',
        '',
      ]);
      const rows = screen.getAllByTestId('scope-row');
      expect(rows).toHaveLength(3);
      expect(rows[0]).toHaveTextContent('ww · repo-api · thread-9f2a');
      expect(rows[1]).toHaveTextContent('personal');
      expect(rows[1]).toHaveTextContent('10,294');
      expect(rows[1]).toHaveTextContent('6,426');
      expect(rows[2]).toHaveTextContent('Whole account');
      for (const row of rows) expect(row.textContent).not.toContain('—');
      // The whole row opens the scope's page; the link is a real URL (copy, new tab).
      expect(within(rows[1]).getByRole('link', { name: /personal/ })).toHaveAttribute(
        'href',
        '/memory?scope=acct%7Cpersonal%7C%7C',
      );
    });

    it('has no detail pane next to the list: no facts, no hint, no pager buttons', () => {
      renderPage([scope()]);
      expect(screen.queryByTestId('memory-detail')).toBeNull();
      expect(screen.queryByTestId('memory-detail-empty')).toBeNull();
      expect(screen.queryByTestId('fact-row')).toBeNull();
      expect(screen.queryByRole('button', { name: /^(next|previous)$/i })).toBeNull();
      expect(listFacts).not.toHaveBeenCalled();
    });

    it('is a canvas page of two cards: the status, then the scopes with their tabs', () => {
      renderPage([scope()]);
      const grid = screen.getByTestId('memory-grid');
      expect(grid.getAttribute('data-ui')).toBe('card-grid');
      const stats = screen.getByTestId('memory-stats');
      const browse = screen.getByTestId('memory-browse');
      expect(stats.getAttribute('data-ui')).toBe('card');
      expect(browse.getAttribute('data-ui')).toBe('card');
      expect(within(browse).getByTestId('scope-list')).toBeInTheDocument();
      expect(within(browse).getByRole('tab', { name: /^scope$/i })).toBeInTheDocument();
      expect(within(stats).getByTestId('memory-status-summary')).toBeInTheDocument();
    });

    it('uses underline tabs for Scope and Key instead of dark filled buttons', () => {
      renderPage([scope()]);
      const scopeTab = screen.getByRole('tab', { name: /^scope$/i });
      expect(scopeTab).toHaveAttribute('aria-selected', 'true');
      expect(screen.getByRole('tab', { name: /^key$/i })).toHaveAttribute('aria-selected', 'false');
      expect(scopeTab.className).toContain('tab-btn');
    });

    it('asks for the Key tab through the URL (?tab=key) and loads the keys only then', async () => {
      renderPage([scope()]);
      expect(listKeys).not.toHaveBeenCalled();
      await fireEvent.click(screen.getByRole('tab', { name: /^key$/i }));
      expect(goto).toHaveBeenLastCalledWith('?tab=key', expect.anything());
      await fireEvent.click(screen.getByRole('tab', { name: /^scope$/i }));
      expect(goto).toHaveBeenLastCalledWith('?', expect.anything());
    });

    it('restores the Key tab from the URL: keys as a table, each row a link to its page', async () => {
      setMockPage({ path: '/memory?tab=key' });
      renderPage([scope()], [key('k1', { name: 'Prod backend' }), key('k2', { disabled: true })]);
      await waitFor(() => expect(screen.getAllByTestId('key-row')).toHaveLength(2));
      expect(screen.getByRole('tab', { name: /^key$/i })).toHaveAttribute('aria-selected', 'true');
      expect(listKeys).toHaveBeenCalledTimes(1);
      const [first, second] = screen.getAllByTestId('key-row');
      expect(first).toHaveTextContent('Prod backend');
      expect(first).toHaveTextContent('helm_live_k1');
      expect(first).toHaveTextContent('proj-a');
      expect(within(first).getByRole('link', { name: /Prod backend/ })).toHaveAttribute(
        'href',
        '/memory?key=k1',
      );
      expect(second).toHaveTextContent('Disabled');
      // The API has no per-key counts, so none are invented.
      expect(first.textContent).not.toMatch(/\d+ facts/);
    });

    it('shows an empty state when there are no scopes', () => {
      renderPage([]);
      expect(screen.getByText(/no memory yet/i)).toBeInTheDocument();
    });

    it('loads the next page of scopes when the end of the list comes into view', async () => {
      listScopes.mockResolvedValue({ rows: [scope({ projectId: 'proj-b' })], total: 51 });
      render(MemoryPage, {
        data: { scopePage: { rows: [scope()], total: 51 }, initialStats: stats() },
      });
      scrollToEnd();
      await waitFor(() => expect(listScopes).toHaveBeenCalledWith({ limit: 50, offset: 1 }));
      await waitFor(() => expect(screen.getByText('proj-b')).toBeInTheDocument());
    });

    it('keeps the Connect via MCP button in the header', async () => {
      renderPage([scope()]);
      await fireEvent.click(screen.getByRole('button', { name: /connect via mcp/i }));
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
  });

  describe('level 1: the status line', () => {
    it('is one muted line: state, queue, wait, last activity', () => {
      renderPage([scope()]);
      const summary = screen.getByTestId('memory-status-summary');
      expect(summary).toHaveTextContent(/queue\s*32/i);
      expect(summary).toHaveTextContent(/lag\s*5m/i);
      expect(summary).toHaveTextContent(/last activity/i);
      expect(summary.querySelector('[data-health="ok"]')).not.toBeNull();
      expect(summary.className).not.toContain('card');
    });

    it('keeps the job and storage details in a Disclosure under the line, closed at first', async () => {
      renderPage([scope()]);
      expect(screen.queryByText(/jobs by type/i)).toBeNull();
      expect(screen.queryByText(/29 pending/i)).toBeNull();
      const toggle = screen.getByTestId('memory-status-toggle');
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(toggle).toHaveTextContent(/job details/i);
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

    it('uses the shared refresh control for status reloads and cadence selection', async () => {
      renderPage([scope()]);
      expect(screen.getByTestId('refresh-control')).toBeInTheDocument();
      await fireEvent.click(screen.getByTestId('refresh-now'));
      await waitFor(() => expect(getMemoryStats).toHaveBeenCalledWith({}));
      await fireEvent.click(screen.getByTestId('refresh-toggle'));
      expect(screen.getByTestId('refresh-menu')).toBeInTheDocument();
      expect(screen.getByTestId('refresh-interval-30')).toBeInTheDocument();
    });
  });

  describe('level 2: a scope page', () => {
    beforeEach(() => setMockPage({ path: SCOPE_URL }));

    it('loads the scope, titles the page with its path and links back to the list', async () => {
      renderPage([scope()]);
      await waitFor(() => expect(listFacts).toHaveBeenCalled());
      expect(listFacts).toHaveBeenCalledWith(
        expect.objectContaining({ accountId: 'acct', projectId: 'proj-a', offset: 0 }),
      );
      expect(listReflections).toHaveBeenCalledWith(
        expect.objectContaining({ accountId: 'acct', projectId: 'proj-a' }),
      );
      expect(getMemoryStats).toHaveBeenCalledWith(
        expect.objectContaining({ accountId: 'acct', projectId: 'proj-a' }),
      );
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('proj-a');
      expect(screen.getByRole('link', { name: /memory/i })).toHaveAttribute('href', '/memory');
      // No list on this page.
      expect(screen.queryByTestId('scope-row')).toBeNull();
      expect(screen.queryByRole('tab')).toBeNull();
    });

    it('shows the counts and the scope levels with their labels (only the ones present)', async () => {
      renderPage([scope({ factCount: 10294, reflectionCount: 6426 })]);
      const meta = await screen.findByTestId('memory-record-meta');
      expect(meta).toHaveTextContent('10,294 facts');
      expect(meta).toHaveTextContent('6,426 reflections');
      expect(meta).toHaveTextContent(/project\s*proj-a/i);
      expect(meta.textContent).not.toMatch(/resource|thread/i);
      expect(meta.textContent).not.toContain('—');
    });

    it('titles an account-wide scope "Whole account"', async () => {
      setMockPage({ path: '/memory?scope=acct%7C%7C%7C' });
      renderPage([scope({ projectId: null })]);
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Whole account');
    });

    it('puts the summary first, then the facts as a table with a 2-line clamp, no stacked mini forms', async () => {
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      const reflectionEl = screen.getByText('The user is a backend engineer working on a gateway.');
      const factEl = screen.getAllByText('User prefers blue')[0];
      expect(reflectionEl.compareDocumentPosition(factEl)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      const factsTable = screen.getByTestId('fact-list');
      expect(
        within(factsTable)
          .getAllByRole('columnheader')
          .map((th) => th.textContent?.trim()),
      ).toEqual(['Subject', 'Content', 'Importance', 'Status', 'Updated', 'More actions']);
      expect(
        within(screen.getAllByTestId('fact-row')[0]).getByText('User prefers blue').className,
      ).toContain('line-clamp-2');
    });

    it('lays the record out as two cards: the summary, then the facts', async () => {
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      expect(screen.getByTestId('memory-record-grid').getAttribute('data-ui')).toBe('card-grid');
      expect(screen.getByTestId('memory-reflections').getAttribute('data-ui')).toBe('card');
      const facts = screen.getByTestId('memory-facts');
      expect(facts.getAttribute('data-ui')).toBe('card');
      expect(within(facts).getByTestId('add-fact')).toBeInTheDocument();
    });

    it('titles the facts section with the number of facts', async () => {
      listFacts.mockResolvedValue({ rows: [fact('f1')], total: 10294 });
      renderPage([scope()]);
      const section = await screen.findByTestId('memory-facts');
      // The count sits right after the title, with its unit ("Facts · 10,294 facts").
      await waitFor(() =>
        expect(
          (within(section).getByRole('heading', { name: 'Facts' }).closest('header') as HTMLElement)
            .textContent,
        ).toContain('10,294 facts'),
      );
      expect(within(section).queryByTestId('section-count')).toBeNull();
    });

    it('labels the fact and reflection status in words, never the raw lowercase key', async () => {
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      expect(within(screen.getAllByTestId('fact-row')[0]).getByText('Active')).toBeInTheDocument();
      expect(within(screen.getAllByTestId('fact-row')[0]).queryByText('active')).toBeNull();
      const reflections = await screen.findByTestId('memory-reflections');
      expect(within(reflections).getByText('Active')).toBeInTheDocument();
      expect(within(reflections).queryByText('active')).toBeNull();
    });

    it('has ONE toolbar row for the facts: search, status and add', async () => {
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      const toolbars = document.querySelectorAll('[data-ui="toolbar"]');
      expect(toolbars).toHaveLength(1);
      const toolbar = toolbars[0] as HTMLElement;
      expect(within(toolbar).getByLabelText(/search facts/i)).toBeInTheDocument();
      expect(within(toolbar).getByLabelText(/fact status filter/i)).toBeInTheDocument();
      expect(within(toolbar).getByTestId('add-fact')).toBeInTheDocument();
      // No separate Search button: typing searches.
      expect(within(toolbar).queryByRole('button', { name: /^search$/i })).toBeNull();
    });

    it('opens the edit dialog from a click anywhere on a fact row', async () => {
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      await fireEvent.click(
        within(screen.getAllByTestId('fact-row')[0]).getByText('User prefers blue'),
      );
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('Edit fact')).toBeInTheDocument();
    });

    it('edits and deletes from the row menu, delete last', async () => {
      const user = userEvent.setup();
      deleteFact.mockResolvedValue(undefined);
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      // No inline buttons on the row.
      expect(within(screen.getAllByTestId('fact-row')[0]).getAllByRole('button')).toHaveLength(1);
      await user.click(within(screen.getAllByTestId('fact-row')[0]).getByTestId('fact-menu'));
      const items = screen.getAllByRole('button').filter((b) => /menu-item/.test(b.className));
      expect(items.map((b) => b.textContent?.trim())).toEqual(['Edit', 'Delete']);
      listFacts.mockClear();
      await user.click(items[1] as HTMLElement);
      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getByText(/only this fact.*source remains.*learn it again.*disable the topic/i)).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: /^delete$/i }));
      await waitFor(() => expect(deleteFact).toHaveBeenCalledWith('f1'));
      // After a delete the list reloads from the top.
      await waitFor(() =>
        expect(listFacts).toHaveBeenCalledWith(expect.objectContaining({ offset: 0 })),
      );
    });

    it('loads more facts when the end of the table comes into view, instead of pager buttons', async () => {
      listFacts.mockResolvedValue({ rows: [fact('f1'), fact('f2')], total: 30 });
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      expect(screen.queryByTestId('pager-next')).toBeNull();
      listFacts.mockClear();
      listFacts.mockResolvedValue({ rows: [fact('f3')], total: 30 });
      scrollToEnd();
      await waitFor(() =>
        expect(listFacts).toHaveBeenCalledWith(expect.objectContaining({ offset: 25, limit: 25 })),
      );
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(3));
    });

    it('searches as you type, puts the text in the URL (replace) and restores it from the URL', async () => {
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      await fireEvent.input(screen.getByLabelText(/search facts/i), { target: { value: 'blue' } });
      await waitFor(() =>
        expect(goto).toHaveBeenCalledWith(
          '?scope=acct%7Cproj-a%7C%7C&q=blue',
          expect.objectContaining({ replaceState: true }),
        ),
      );
      listFacts.mockClear();
      setMockPage({ path: `${SCOPE_URL}&q=blue` });
      await waitFor(() =>
        expect(listFacts).toHaveBeenCalledWith(
          expect.objectContaining({ search: 'blue', offset: 0 }),
        ),
      );
    });

    it('fills the search box and the status from a copied link', async () => {
      setMockPage({ path: `${SCOPE_URL}&q=cat&status=archived` });
      renderPage([scope()]);
      await waitFor(() =>
        expect(listFacts).toHaveBeenCalledWith(
          expect.objectContaining({ search: 'cat', status: 'archived' }),
        ),
      );
      expect(screen.getByLabelText(/search facts/i)).toHaveValue('cat');
      expect(screen.getByLabelText(/fact status filter/i)).toHaveTextContent(/archived/i);
    });

    it('exposes a Superseded status and writes the filter into the URL', async () => {
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row').length).toBe(2));
      const statusSelect = screen.getByLabelText(/fact status filter/i);
      expect((await readOptions(statusSelect)).map((o) => o.label.toLowerCase())).toContain(
        'superseded',
      );
      await chooseValue(statusSelect, 'superseded');
      expect(goto).toHaveBeenLastCalledWith(
        '?scope=acct%7Cproj-a%7C%7C&status=superseded',
        expect.objectContaining({ replaceState: true }),
      );
      listFacts.mockClear();
      setMockPage({ path: `${SCOPE_URL}&status=superseded` });
      await waitFor(() =>
        expect(listFacts).toHaveBeenCalledWith(expect.objectContaining({ status: 'superseded' })),
      );
    });

    it('shows the summary with its status, version and time, and edit / delete as quiet actions', async () => {
      renderPage([scope()]);
      const text = await screen.findByText('The user is a backend engineer working on a gateway.');
      const section = screen.getByTestId('memory-reflections');
      expect(section).toContainElement(text);
      expect(section).toHaveTextContent(/version\s*3/i);
      const edit = within(section).getByRole('button', { name: /^edit$/i });
      const del = within(section).getByRole('button', { name: /^delete$/i });
      expect(edit.className).toContain('btn-quiet');
      expect(del.className).toContain('btn-quiet');
      // Long free-form prose sits in a reading measure, not a card.
      expect(text.className).toMatch(/max-w-\[46rem\]/);
      expect(screen.getByTestId('reflection-row').className).not.toContain('card');
    });

    it('lists several summaries as flat blocks, each with its own actions', async () => {
      listReflections.mockResolvedValue({
        rows: [
          reflection('r1'),
          reflection('r2', { reflectionText: 'Older summary.', version: 2 }),
        ],
        total: 2,
      });
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('reflection-row')).toHaveLength(2));
      for (const row of screen.getAllByTestId('reflection-row')) {
        expect(within(row).getByRole('button', { name: /^edit$/i })).toBeInTheDocument();
        expect(within(row).getByRole('button', { name: /^delete$/i })).toBeInTheDocument();
      }
    });

    it('delete on an ACTIVE reflection warns it is a soft-delete (archive)', async () => {
      renderPage([scope()]);
      await screen.findByTestId('reflection-row');
      const section = screen.getByTestId('memory-reflections');
      await fireEvent.click(within(section).getByRole('button', { name: /^delete$/i }));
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
      await screen.findByTestId('reflection-row');
      const section = screen.getByTestId('memory-reflections');
      await fireEvent.click(within(section).getByRole('button', { name: /^delete$/i }));
      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getByText(/every archived summary in this scope/i)).toBeInTheDocument();
      expect(deleteReflection).not.toHaveBeenCalled();
      expect(within(dialog).getByText(/original messages, derived facts and backups are unaffected/i)).toBeInTheDocument();
      expect(within(dialog).getByText(/permanently/i)).toBeInTheDocument();
      await fireEvent.click(within(dialog).getByRole('button', { name: /^delete$/i }));
      await waitFor(() => expect(deleteReflection).toHaveBeenCalledWith('r1', true));
    });

    it('Add fact opens the dialog and creates a fact in this scope, then reloads from the top', async () => {
      createFact.mockResolvedValue({
        fact: fact('new'),
        added: ['new'],
        resurrected: [],
        superseded: [],
        deduped: false,
      });
      renderPage([scope()]);
      await waitFor(() => expect(screen.getByTestId('add-fact')).toBeInTheDocument());
      await fireEvent.click(screen.getByTestId('add-fact'));
      const dialog = screen.getByRole('dialog');
      await fireEvent.input(within(dialog).getByLabelText(/^subject$/i), {
        target: { value: 'pet' },
      });
      await fireEvent.input(within(dialog).getByLabelText(/^fact text$/i), {
        target: { value: 'Has a cat named Cola.' },
      });
      listFacts.mockClear();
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
      await waitFor(() =>
        expect(listFacts).toHaveBeenCalledWith(expect.objectContaining({ offset: 0 })),
      );
    });

    it('does not push the same URL again when it loads from the URL', async () => {
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      expect(goto).not.toHaveBeenCalled();
    });

    it('returns to the list when the URL loses the scope (back), and reloads the counts', async () => {
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      listScopes.mockResolvedValue({ rows: [scope({ factCount: 3 })], total: 1 });
      getMemoryStats.mockClear();
      setMockPage({ path: '/memory' });
      await waitFor(() => expect(screen.getAllByTestId('scope-row')).toHaveLength(1));
      expect(screen.queryByTestId('fact-row')).toBeNull();
      await waitFor(() => expect(getMemoryStats).toHaveBeenCalledWith({}));
      await waitFor(() => expect(listScopes).toHaveBeenCalledWith({ limit: 50, offset: 0 }));
    });
  });

  describe('level 2: a key page', () => {
    it('resolves the key to its account and project and titles the page with the key name', async () => {
      setMockPage({ path: '/memory?key=k1' });
      renderPage([scope()], [key('k1', { name: 'Prod backend' })]);
      await waitFor(() => expect(resolveKey).toHaveBeenCalledWith('k1'));
      await waitFor(() =>
        expect(listFacts).toHaveBeenCalledWith(
          expect.objectContaining({ accountId: 'acct', projectId: 'proj-a' }),
        ),
      );
      await waitFor(() =>
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Prod backend'),
      );
      expect(screen.getByRole('link', { name: /memory/i })).toHaveAttribute(
        'href',
        '/memory?tab=key',
      );
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
    });

    it('follows the URL from the list to a key page (a link a key detail page uses)', async () => {
      renderPage([scope()]);
      setMockPage({ path: '/memory?key=k1' });
      await waitFor(() => expect(resolveKey).toHaveBeenCalledWith('k1'));
    });

    it('surfaces an unknown key as an error', async () => {
      resolveKey.mockRejectedValue(new Error('key not found'));
      setMockPage({ path: '/memory?key=ghost' });
      renderPage([scope()]);
      await waitFor(() => expect(resolveKey).toHaveBeenCalledWith('ghost'));
      await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('key not found'));
    });
  });
});
