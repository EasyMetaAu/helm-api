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
//   /memory                 the list: numbers, memory spaces (cards), keys, operating details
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
    it('shows each memory space as a card: project, a summary preview, the fact count and when it last learned', async () => {
      renderPage([
        scope({ projectId: 'ww', resourceId: 'repo-api', threadId: 'thread-9f2a', factCount: 12 }),
        scope({ projectId: 'personal', factCount: 10294 }),
        scope({ projectId: null, resourceId: null, threadId: null }),
      ]);
      const cards = screen.getAllByTestId('scope-row');
      expect(cards).toHaveLength(3);
      for (const card of cards) expect(card.getAttribute('data-ui')).toBe('card');
      expect(cards[0]).toHaveTextContent('ww');
      expect(cards[0]).toHaveTextContent('repo-api');
      expect(cards[0]).toHaveTextContent('thread-9f2a');
      expect(cards[1]).toHaveTextContent('10,294 facts');
      expect(cards[1]).toHaveTextContent(/last learned/i);
      expect(cards[2]).toHaveTextContent('Whole account');
      for (const card of cards) expect(card.textContent).not.toContain('—');
      // No developer words on a card.
      expect(screen.getByTestId('memory-spaces').textContent).not.toMatch(
        /scope|reflection|version|lag|queue/i,
      );
      // The whole card is one link, and a real URL (copy, new tab).
      expect(within(cards[1]).getByTestId('scope-link')).toHaveAttribute(
        'href',
        '/memory?scope=acct%7Cpersonal%7C%7C',
      );
      // A short preview of the summary arrives for each card.
      await waitFor(() => expect(screen.getAllByTestId('scope-preview')).toHaveLength(3));
      expect(screen.getAllByTestId('scope-preview')[0]).toHaveTextContent(/backend engineer/);
    });

    it('has no detail pane next to the list: no facts, no hint, no pager buttons', () => {
      renderPage([scope()]);
      expect(screen.queryByTestId('memory-detail')).toBeNull();
      expect(screen.queryByTestId('fact-row')).toBeNull();
      expect(screen.queryByRole('button', { name: /^(next|previous)$/i })).toBeNull();
      expect(listFacts).not.toHaveBeenCalled();
    });

    it('is a canvas page: the numbers, the memory spaces, the keys, then the operating details', () => {
      renderPage([scope()]);
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Memory');
      expect(screen.getByTestId('memory-grid').getAttribute('data-ui')).toBe('card-grid');
      expect(screen.getByTestId('memory-stats').getAttribute('data-ui')).toBe('card');
      expect(screen.getByTestId('memory-spaces').getAttribute('data-ui')).toBe('card-grid');
      const order = ['memory-stats', 'memory-spaces', 'memory-keys', 'memory-ops'].map((id) =>
        screen.getByTestId(id),
      );
      for (let i = 1; i < order.length; i++) {
        expect(order[i - 1].compareDocumentPosition(order[i])).toBe(
          Node.DOCUMENT_POSITION_FOLLOWING,
        );
      }
      // The old tabs are gone.
      expect(screen.queryByRole('tab')).toBeNull();
    });

    it('shows the numbers in plain words with units, and says nothing about queues while healthy', () => {
      getMemoryStats.mockResolvedValue(stats());
      render(MemoryPage, {
        data: {
          scopePage: { rows: [scope()], total: 1 },
          initialStats: stats({
            storage: {
              threads: 50,
              messages: 1249,
              observations: 19,
              facts: 12000,
              activeFacts: 10294,
              reflections: 6426,
              activeReflections: 6000,
            },
            queue: { ...stats().queue, pending: 0, running: 0, staleRunning: 0, open: 0 },
          }),
        },
      });
      expect(screen.getByTestId('memory-stat-facts')).toHaveTextContent(/10,294\s*facts/);
      expect(screen.getByTestId('memory-stat-summary')).toHaveTextContent(/6,426\s*times/);
      expect(screen.getByTestId('memory-stat-conversations')).toHaveTextContent(
        /50\s*conversations/,
      );
      expect(screen.queryByTestId('memory-stat-background')).toBeNull();
    });

    it('shows a background-work cell only while jobs are running', () => {
      renderPage([scope()]);
      expect(screen.getByTestId('memory-stat-background')).toHaveTextContent(/32\s*items/);
    });

    it('scrolls to the keys when an old ?tab=key link is opened, and loads the keys', async () => {
      const scrollIntoView = vi.fn();
      Element.prototype.scrollIntoView = scrollIntoView;
      setMockPage({ path: '/memory?tab=key' });
      renderPage([scope()], [key('k1', { name: 'Prod backend' })]);
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
      expect(screen.getByTestId('memory-keys')).toBeInTheDocument();
    });

    it('lists the keys with memory on first; each row is a link to that key’s memory, in words', async () => {
      renderPage(
        [scope()],
        [
          key('k0', { name: 'Idle', memory_mode: 'off', memory_project_id: null }),
          key('k1', { name: 'Prod backend' }),
          key('k2', { memory_mode: 'observe', memory_project_id: null, disabled: true }),
        ],
      );
      await waitFor(() => expect(screen.getAllByTestId('key-row')).toHaveLength(3));
      expect(listKeys).toHaveBeenCalledTimes(1);
      const [first, second, third] = screen.getAllByTestId('key-row');
      expect(first).toHaveTextContent('Prod backend');
      expect(first).toHaveTextContent('Record and use');
      expect(first).toHaveTextContent('proj-a');
      expect(second).toHaveTextContent('Record only');
      expect(second).toHaveTextContent('Only this key');
      expect(second).toHaveTextContent('Disabled');
      expect(third).toHaveTextContent('Memory off');
      expect(within(first).getByRole('link', { name: /Prod backend/ })).toHaveAttribute(
        'href',
        '/memory?key=k1',
      );
      // Raw enum values never reach the screen.
      expect(screen.getByTestId('key-list').textContent).not.toMatch(/\b(inject|observe)\b/);
    });

    it('shows an empty state when there are no spaces', () => {
      renderPage([]);
      expect(screen.getByText(/no memory yet/i)).toBeInTheDocument();
    });

    it('loads the next page of spaces when the end of the list comes into view', async () => {
      listScopes.mockResolvedValue({ rows: [scope({ projectId: 'proj-b' })], total: 51 });
      render(MemoryPage, {
        data: { scopePage: { rows: [scope()], total: 51 }, initialStats: stats() },
      });
      scrollToEnd();
      await waitFor(() => expect(listScopes).toHaveBeenCalledWith({ limit: 50, offset: 1 }));
      await waitFor(() => expect(screen.getByText('proj-b')).toBeInTheDocument());
    });

    it('keeps Connect via MCP as a secondary button in the header', async () => {
      renderPage([scope()]);
      const button = screen.getByRole('button', { name: /connect via mcp/i });
      expect(button.className).toContain('btn-secondary');
      await fireEvent.click(button);
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('uses the shared refresh control for number reloads and cadence selection', async () => {
      renderPage([scope()]);
      expect(screen.getByTestId('refresh-control')).toBeInTheDocument();
      await fireEvent.click(screen.getByTestId('refresh-now'));
      await waitFor(() => expect(getMemoryStats).toHaveBeenCalledWith({}));
      await fireEvent.click(screen.getByTestId('refresh-toggle'));
      expect(screen.getByTestId('refresh-menu')).toBeInTheDocument();
      expect(screen.getByTestId('refresh-interval-30')).toBeInTheDocument();
    });
  });

  describe('level 1: the operating details', () => {
    it('keeps the numbers for operators in a closed Disclosure at the bottom', async () => {
      renderPage([scope()]);
      const toggle = screen.getByTestId('memory-status-toggle');
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(toggle).toHaveTextContent(/operating details/i);
      expect(screen.queryByText(/jobs waiting/i)).toBeNull();
      await fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByText(/jobs waiting/i)).toBeInTheDocument();
      expect(localStorage.getItem('helm.memory.status-open')).toBe('1');
    });

    it('opens expanded when the operator left it expanded last time', () => {
      localStorage.setItem('helm.memory.status-open', '1');
      renderPage([scope()]);
      expect(screen.getByTestId('memory-status-toggle')).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByText(/jobs waiting/i)).toBeInTheDocument();
    });

    it('writes every count with its unit, with no slash pairs', async () => {
      localStorage.setItem('helm.memory.status-open', '1');
      renderPage([scope()]);
      const details = screen.getByTestId('memory-status-details');
      expect(details.textContent).not.toMatch(/\d\s*\/\s*\d/);
      expect(details).toHaveTextContent(/1,249\s*messages/);
    });
  });

  describe('level 2: a memory space', () => {
    beforeEach(() => setMockPage({ path: SCOPE_URL }));

    it('loads the space, titles the page with the project and links back to the memory list', async () => {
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
      // The back link is the page header's breadcrumb: Memory › proj-a.
      expect(screen.queryByTestId('scope-row')).toBeNull();
      expect(screen.queryByRole('tab')).toBeNull();
    });

    it('says what the page is about in one line: the project and the number of facts', async () => {
      renderPage([scope({ factCount: 10294 })]);
      const meta = await screen.findByTestId('memory-record-meta');
      expect(meta).toHaveTextContent(/project\s*proj-a/i);
      expect(meta).toHaveTextContent('10,294 facts');
      expect(meta.textContent).not.toMatch(/reflection|resource|thread/i);
      expect(meta.textContent).not.toContain('—');
    });

    it('titles an account-wide space "Whole account"', async () => {
      setMockPage({ path: '/memory?scope=acct%7C%7C%7C' });
      renderPage([scope({ projectId: null })]);
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Whole account');
    });

    it('lays the page out as cards: the numbers, the project summary, then the remembered facts', async () => {
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      expect(screen.getByTestId('memory-record-grid').getAttribute('data-ui')).toBe('card-grid');
      const order = ['memory-record-stats', 'memory-reflections', 'memory-facts'].map((id) =>
        screen.getByTestId(id),
      );
      for (const card of order) expect(card.getAttribute('data-ui')).toBe('card');
      for (let i = 1; i < order.length; i++) {
        expect(order[i - 1].compareDocumentPosition(order[i])).toBe(
          Node.DOCUMENT_POSITION_FOLLOWING,
        );
      }
      expect(screen.getByTestId('memory-facts')).toHaveTextContent('Remembered facts');
      expect(
        within(screen.getByTestId('memory-facts')).getByTestId('add-fact'),
      ).toBeInTheDocument();
    });

    it('shows the facts as a table: subject, the fact with where it came from, and no column that says the same on every row', async () => {
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      const table = screen.getByTestId('fact-list');
      // Every fact has the same importance and the filter shows only live facts, so neither column appears.
      expect(
        within(table)
          .getAllByRole('columnheader')
          .map((th) => th.textContent?.trim())
          .filter(Boolean),
      ).toEqual(['Subject', 'Fact', 'More actions']);
      expect(
        within(screen.getAllByTestId('fact-row')[0]).getByText('User prefers blue').className,
      ).toContain('line-clamp-3');
    });

    it('shows the importance column, in words, once the facts differ', async () => {
      listFacts.mockResolvedValue({
        rows: [fact('f1', { importance: 0.2 }), fact('f2', { importance: 0.9 })],
        total: 2,
      });
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      const rows = screen.getAllByTestId('fact-row');
      expect(rows[0]).toHaveTextContent('Low');
      expect(rows[1]).toHaveTextContent('High');
      expect(screen.getByTestId('fact-list').textContent).not.toMatch(/0\.[29]/);
    });

    it('words the fact status, never the raw lowercase key, and shows it once the filter is not "Active"', async () => {
      setMockPage({ path: `${SCOPE_URL}&status=all` });
      listFacts.mockResolvedValue({
        rows: [
          fact('f1'),
          fact('f2', { status: 'pruned' }),
          fact('f3', { expiredAt: '2026-06-11T00:00:00.000Z' }),
        ],
        total: 3,
      });
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(3));
      const statuses = screen.getAllByTestId('fact-status').map((el) => el.textContent?.trim());
      expect(statuses).toEqual(['Active', 'Deleted', 'Replaced']);
    });

    it('has ONE toolbar row for the facts: search, a status switch and add', async () => {
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      const toolbars = document.querySelectorAll('[data-ui="toolbar"]');
      expect(toolbars).toHaveLength(1);
      const toolbar = toolbars[0] as HTMLElement;
      expect(within(toolbar).getByLabelText(/search facts/i)).toBeInTheDocument();
      const status = within(toolbar).getByRole('radiogroup', { name: /fact status filter/i });
      expect(
        within(status)
          .getAllByRole('radio')
          .map((radio) => radio.textContent?.trim()),
      ).toEqual(['Active', 'Replaced', 'Archived', 'Deleted', 'All']);
      expect(within(toolbar).getByTestId('add-fact').className).toContain('btn-primary-sm');
      expect(within(toolbar).queryByRole('button', { name: /^search$/i })).toBeNull();
    });

    it('opens the edit dialog from a click anywhere on a fact row, and puts ?fact= in the URL', async () => {
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      await fireEvent.click(
        within(screen.getAllByTestId('fact-row')[0]).getByText('User prefers blue'),
      );
      expect(goto).toHaveBeenLastCalledWith(
        '?scope=acct%7Cproj-a%7C%7C&fact=f1',
        expect.anything(),
      );
    });

    it('restores the edit dialog from ?fact=<id>, with the subject fixed', async () => {
      setMockPage({ path: `${SCOPE_URL}&fact=f2` });
      renderPage([scope()]);
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('Edit fact')).toBeInTheDocument();
      // The subject is shown and cannot be changed.
      const subject = within(dialog).getByLabelText(/^subject$/i);
      expect(subject).toHaveValue('favorite_color');
      expect(subject).toHaveAttribute('readonly');
    });

    it('restores the add dialog from ?add=1', async () => {
      setMockPage({ path: `${SCOPE_URL}&add=1` });
      renderPage([scope()]);
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByRole('heading', { name: 'Add fact' })).toBeInTheDocument();
    });

    it('edits and deletes from the row menu, delete last', async () => {
      const user = userEvent.setup();
      deleteFact.mockResolvedValue(undefined);
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      await user.click(within(screen.getAllByTestId('fact-row')[0]).getByTestId('fact-menu'));
      const items = screen.getAllByRole('button').filter((b) => /menu-item/.test(b.className));
      expect(items.map((b) => b.textContent?.trim())).toEqual(['Edit', 'Delete']);
      listFacts.mockClear();
      await user.click(items[1] as HTMLElement);
      const dialog = screen.getByRole('dialog');
      expect(
        within(dialog).getByText(/only this fact is removed.*learn it again/i),
      ).toBeInTheDocument();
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
      expect(screen.getByRole('radio', { name: 'Archived' })).toBeChecked();
    });

    it('offers a "Replaced" status and writes the filter into the URL', async () => {
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row').length).toBe(2));
      await fireEvent.click(screen.getByRole('radio', { name: 'Replaced' }));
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

    it('shows the project summary as paragraphs with "updated N times" (never a version), and edit / delete in the header', async () => {
      renderPage([scope()]);
      const text = await screen.findByText('The user is a backend engineer working on a gateway.');
      const section = screen.getByTestId('memory-reflections');
      expect(section).toContainElement(text);
      expect(section).toHaveTextContent(/updated 3 times/i);
      expect(section.textContent).not.toMatch(/version/i);
      expect(within(section).getByRole('button', { name: /^edit$/i }).className).toContain(
        'btn-secondary',
      );
      expect(within(section).getByRole('button', { name: /^delete$/i }).className).toContain(
        'btn-quiet-danger',
      );
    });

    it('shows earlier versions only when the status is "All"', async () => {
      listReflections.mockResolvedValue({
        rows: [
          reflection('r1'),
          reflection('r2', { reflectionText: 'Older summary.', version: 2, status: 'archived' }),
        ],
        total: 2,
      });
      renderPage([scope()]);
      await screen.findByText('The user is a backend engineer working on a gateway.');
      expect(screen.queryByText('Older summary.')).toBeNull();
    });

    it('shows an empty summary in words, not an empty box', async () => {
      listReflections.mockResolvedValue({ rows: [], total: 0 });
      renderPage([scope()]);
      expect(await screen.findByText('No summary yet')).toBeInTheDocument();
    });

    it('delete on the active summary says it is archived, not erased', async () => {
      renderPage([scope()]);
      await screen.findByText('The user is a backend engineer working on a gateway.');
      const section = screen.getByTestId('memory-reflections');
      await fireEvent.click(within(section).getByRole('button', { name: /^delete$/i }));
      const dialog = screen.getByRole('dialog');
      expect(within(dialog).getByText(/archived, not erased/i)).toBeInTheDocument();
    });

    it('Add fact opens the dialog (?add=1) and creates a fact in this space, then reloads from the top', async () => {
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
      expect(goto).toHaveBeenLastCalledWith('?scope=acct%7Cproj-a%7C%7C&add=1', expect.anything());
      setMockPage({ path: `${SCOPE_URL}&add=1` });
      const dialog = await screen.findByRole('dialog');
      await fireEvent.input(within(dialog).getByLabelText(/^subject$/i), {
        target: { value: 'pet' },
      });
      await fireEvent.input(within(dialog).getByLabelText(/^fact$/i), {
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
            importance: 0.5,
          }),
        ),
      );
    });

    it('does not push the same URL again when it loads from the URL', async () => {
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      expect(goto).not.toHaveBeenCalled();
    });

    it('returns to the list when the URL loses the space (back), and reloads the numbers', async () => {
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
