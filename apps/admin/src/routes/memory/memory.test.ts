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
    it('lists the memory spaces as ONE table in a titled card: name, summary preview, facts and last learned', async () => {
      renderPage([
        scope({ projectId: 'ww', resourceId: 'repo-api', threadId: 'thread-9f2a', factCount: 12 }),
        scope({ projectId: 'personal', factCount: 10294 }),
        scope({ projectId: null, resourceId: null, threadId: null, reflectionCount: 0 }),
      ]);
      const card = screen.getByTestId('memory-spaces');
      expect(card.getAttribute('data-ui')).toBe('card');
      expect(card).toHaveTextContent('Memory spaces');
      // The title already says "spaces": the count beside it is only "3 in total".
      expect(card).toHaveTextContent('3 in total');
      expect(card).not.toHaveTextContent('3 spaces');
      expect(
        within(card)
          .getAllByRole('columnheader')
          .map((th) => th.textContent?.trim()),
      ).toEqual(['Name', 'Summary', 'Facts', 'Last learned']);
      const rows = screen.getAllByTestId('scope-row');
      expect(rows).toHaveLength(3);
      expect(rows[0]).toHaveTextContent('ww');
      expect(rows[0]).toHaveTextContent('repo-api');
      expect(rows[0]).toHaveTextContent('thread-9f2a');
      expect(rows[1]).toHaveTextContent('10,294');
      expect(rows[2]).toHaveTextContent('Whole account');
      // No developer words, no dashes.
      expect(card.textContent).not.toMatch(/scope|reflection|version|lag|queue/i);
      for (const row of rows) expect(row.textContent).not.toContain('—');
      // Every row is a real link (copy it, open it in a new tab) and the whole row opens it.
      expect(within(rows[1]).getByRole('link')).toHaveAttribute(
        'href',
        '/memory?scope=acct%7Cpersonal%7C%7C',
      );
      // A short preview of the summary arrives for each space that has one; one without says so.
      await waitFor(() => expect(screen.getAllByTestId('scope-preview')).toHaveLength(2));
      expect(screen.getAllByTestId('scope-preview')[0]).toHaveTextContent(/backend engineer/);
      expect(screen.getAllByTestId('scope-preview')[0].className).toContain('line-clamp-2');
      expect(rows[2]).toHaveTextContent('No summary yet');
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
      expect(screen.getByTestId('memory-spaces').getAttribute('data-ui')).toBe('card');
      expect(screen.getByTestId('memory-keys').getAttribute('data-ui')).toBe('card');
      // The numbers sit in a card with no title of their own: no "Overview" repeated.
      expect(within(screen.getByTestId('memory-stats')).queryByRole('heading')).toBeNull();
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
        /Conversations\s*50\s*recorded|50\s*recorded/,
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

    const threeKeys = [
      key('k0', { name: 'Idle', memory_mode: 'off', memory_project_id: null }),
      key('k1', { name: 'Prod backend' }),
      key('k2', { memory_mode: 'observe', memory_project_id: null, disabled: true }),
    ];

    it('lists only the keys with memory on by default; each row is a link to that key’s memory, in words', async () => {
      renderPage([scope()], threeKeys);
      await waitFor(() => expect(screen.getAllByTestId('key-row')).toHaveLength(2));
      expect(listKeys).toHaveBeenCalledTimes(1);
      const [first, second] = screen.getAllByTestId('key-row');
      expect(first).toHaveTextContent('Prod backend');
      expect(first).toHaveTextContent('Record and use');
      expect(first).toHaveTextContent('proj-a');
      expect(second).toHaveTextContent('Record only');
      expect(second).toHaveTextContent('Only this key');
      expect(second).toHaveTextContent('Disabled');
      expect(screen.queryByText('Idle')).toBeNull();
      expect(within(first).getByRole('link', { name: /Prod backend/ })).toHaveAttribute(
        'href',
        '/memory?key=k1',
      );
      // Raw enum values never reach the screen.
      expect(screen.getByTestId('key-list').textContent).not.toMatch(/\b(inject|observe)\b/);
      // The card says what it lists.
      expect(screen.getByTestId('memory-keys')).toHaveTextContent('Which keys use memory');
    });

    it('sizes the keys table like the spaces table above it: the same first column, the space beside it, the mode last, and the space never hidden on a phone', async () => {
      renderPage([scope()], threeKeys);
      await waitFor(() => expect(screen.getAllByTestId('key-row')).toHaveLength(2));
      const headers = (testid: string) =>
        within(screen.getByTestId(testid)).getAllByRole('columnheader');
      const keys = headers('key-list');
      expect(keys.map((h) => h.textContent?.trim())).toEqual([
        'Name',
        'Memory space',
        'Memory mode',
      ]);
      // The name column is as wide as the name column of the spaces table, so the second column
      // of both tables starts at the same edge.
      expect(keys[0]?.getAttribute('style')).toBe(headers('scope-list')[0]?.getAttribute('style'));
      expect(keys[0]?.getAttribute('style')).toContain('width');
      for (const header of keys) expect(header).not.toHaveAttribute('data-hide-below');
    });

    it('switches between "Turned on" and "All" with the counts on the switch, and puts it in the URL', async () => {
      renderPage([scope()], threeKeys);
      await waitFor(() => expect(screen.getAllByTestId('key-row')).toHaveLength(2));
      const filter = screen.getByRole('radiogroup', { name: /which keys/i });
      const radios = within(filter).getAllByRole('radio');
      expect(radios.map((r) => r.textContent?.trim())).toEqual(['Turned on 2', 'All 3']);
      expect(radios[0]).toHaveAttribute('aria-checked', 'true');
      await fireEvent.click(radios[1]);
      expect(goto).toHaveBeenLastCalledWith(
        '?keys=all',
        expect.objectContaining({ replaceState: true }),
      );
      setMockPage({ path: '/memory?keys=all' });
      await waitFor(() => expect(screen.getAllByTestId('key-row')).toHaveLength(3));
      expect(screen.getAllByTestId('key-row')[2]).toHaveTextContent('Memory off');
      expect(screen.getByRole('radio', { name: 'All 3' })).toHaveAttribute('aria-checked', 'true');
    });

    it('explains an empty "Turned on" list and links to the keys, where memory is turned on', async () => {
      renderPage(
        [scope()],
        [key('k0', { name: 'Idle', memory_mode: 'off', memory_project_id: null })],
      );
      const empty = await screen.findByTestId('keys-empty');
      expect(empty).toHaveTextContent('No key has memory turned on yet');
      expect(empty).toHaveTextContent(
        'Helm only records conversations once you turn memory on in a key’s settings.',
      );
      expect(within(empty).getByRole('link', { name: 'Turn it on' })).toHaveAttribute(
        'href',
        '/keys',
      );
    });

    it('shows an empty state with a way forward when there are no spaces', () => {
      renderPage([]);
      const empty = screen.getByTestId('scope-empty');
      expect(empty).toHaveTextContent('No memory yet');
      expect(empty).toHaveTextContent('Turn memory on in a key’s settings');
      expect(within(empty).getByRole('link', { name: 'Turn it on' })).toHaveAttribute(
        'href',
        '/keys',
      );
    });

    it('shows a quiet skeleton, not a bare word, while the keys load for the first time', () => {
      listKeys.mockReturnValue(new Promise(() => {}));
      render(MemoryPage, {
        data: { scopePage: { rows: [scope()], total: 1 }, initialStats: stats() },
      });
      expect(screen.getByTestId('keys-skeleton')).toHaveAttribute('aria-hidden', 'true');
    });

    it('says the keys could not be loaded, with a retry, instead of a skeleton that never ends', async () => {
      listKeys.mockRejectedValue(new Error('boom'));
      render(MemoryPage, {
        data: { scopePage: { rows: [scope()], total: 1 }, initialStats: stats() },
      });
      const failed = await screen.findByTestId('keys-error');
      expect(failed).toHaveTextContent('The keys could not be loaded.');
      expect(screen.queryByTestId('keys-skeleton')).toBeNull();
      expect(screen.queryByTestId('keys-empty')).toBeNull();
      listKeys.mockResolvedValue([key('k1')]);
      await fireEvent.click(within(failed).getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(screen.getAllByTestId('key-row')).toHaveLength(1));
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

    it('keeps the spaces already scrolled in when it refreshes', async () => {
      const all = Array.from({ length: 60 }, (_, i) => scope({ projectId: `space-${i}` }));
      listScopes.mockImplementation(async (q: { limit: number; offset: number }) => ({
        rows: all.slice(q.offset, q.offset + q.limit),
        total: 60,
      }));
      render(MemoryPage, { data: { scopePage: { rows: all, total: 60 }, initialStats: stats() } });
      listScopes.mockClear();
      await fireEvent.click(screen.getByTestId('refresh-now'));
      await waitFor(() => expect(listScopes).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(screen.getByText('space-59')).toBeInTheDocument();
    });

    it('keeps Connect via MCP as a secondary button in the header', async () => {
      renderPage([scope()]);
      const button = screen.getByRole('button', { name: /connect via mcp/i });
      expect(button.className).toContain('btn-secondary');
      await fireEvent.click(button);
      // The guide is part of the URL: a refresh, Back and a copied link bring it back.
      expect(goto).toHaveBeenLastCalledWith('?mcp=chatgpt', expect.anything());
      setMockPage({ path: '/memory?mcp=claude' });
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByRole('tab', { name: 'Claude Code' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
    });

    it('puts the refresh control next to the MCP button in the header, not in a card', () => {
      renderPage([scope()]);
      const header = screen.getByRole('heading', { level: 1 }).closest('header') as HTMLElement;
      expect(within(header).getByTestId('refresh-control')).toBeInTheDocument();
      expect(
        within(screen.getByTestId('memory-stats')).queryByTestId('refresh-control'),
      ).toBeNull();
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
      expect(screen.queryByText(/background jobs/i)).toBeNull();
      await fireEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByText(/background jobs/i)).toBeInTheDocument();
      expect(localStorage.getItem('helm.memory.status-open')).toBe('1');
    });

    it('opens expanded when the operator left it expanded last time', () => {
      localStorage.setItem('helm.memory.status-open', '1');
      renderPage([scope()]);
      expect(screen.getByTestId('memory-status-toggle')).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByText(/background jobs/i)).toBeInTheDocument();
    });

    it('writes every count with its unit, with no slash pairs, in titled groups', async () => {
      localStorage.setItem('helm.memory.status-open', '1');
      renderPage([scope()]);
      const details = screen.getByTestId('memory-status-details');
      expect(details.textContent).not.toMatch(/\d\s*\/\s*\d/);
      expect(details).toHaveTextContent(/29\s*items/);
      const groups = within(details).getAllByTestId('memory-ops-group');
      expect(groups.length).toBeGreaterThanOrEqual(2);
      for (const group of groups) expect(within(group).getByRole('heading')).toBeInTheDocument();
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

    it('prints no meta line under a title it would only repeat, and the fact count only once', async () => {
      getMemoryStats.mockResolvedValue(
        stats({ storage: { ...stats().storage, activeFacts: 10294, facts: 10294 } }),
      );
      renderPage([scope({ factCount: 10294 })]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      await waitFor(() => expect(screen.getAllByText(/10,294/)).toHaveLength(1));
      expect(screen.queryByTestId('memory-record-meta')).toBeNull();
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('proj-a');
      // The count lives in the numbers card only.
      expect(screen.getAllByText(/10,294/)).toHaveLength(1);
    });

    it('keeps the meta line for a space that is narrowed to a resource or a conversation', async () => {
      setMockPage({ path: '/memory?scope=acct%7Cproj-a%7Crepo-api%7Cthread-9f2a' });
      renderPage([scope({ resourceId: 'repo-api', threadId: 'thread-9f2a' })]);
      const meta = await screen.findByTestId('memory-record-meta');
      expect(meta).toHaveTextContent(/resource\s*repo-api/i);
      expect(meta).toHaveTextContent(/thread\s*thread-9f2a/i);
      expect(meta.textContent).not.toMatch(/reflection|facts/i);
    });

    it('keeps the meta line for a key page: it says which project the key writes to', async () => {
      setMockPage({ path: '/memory?key=k1' });
      renderPage([scope()], [key('k1', { name: 'Prod backend' })]);
      const meta = await screen.findByTestId('memory-record-meta');
      expect(meta).toHaveTextContent(/project\s*proj-a/i);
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
      // No "Overview" card title and no count in the facts heading while nothing is filtered.
      expect(screen.queryByRole('heading', { name: 'Overview' })).toBeNull();
      expect(screen.getByTestId('memory-facts')).not.toHaveTextContent(/found|2 facts/i);
    });

    it('counts the facts in the heading only while a search or a status other than Active is on', async () => {
      setMockPage({ path: `${SCOPE_URL}&q=blue` });
      listFacts.mockResolvedValue({ rows: [fact('f1'), fact('f2')], total: 12 });
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      expect(screen.getByTestId('memory-facts')).toHaveTextContent('Found 12');
    });

    it('opens the space with a skeleton in the final layout, not a bare "Loading…"', async () => {
      listFacts.mockReturnValue(new Promise(() => {}));
      renderPage([scope()]);
      expect(await screen.findByTestId('facts-skeleton')).toHaveAttribute('aria-hidden', 'true');
      expect(screen.getByTestId('memory-facts')).toContainElement(
        screen.getByTestId('facts-skeleton'),
      );
    });

    it('loads the numbers and the summary as grey shapes of their final size, not a thin bar and a word', async () => {
      getMemoryStats.mockReturnValue(new Promise(() => {}));
      listReflections.mockReturnValue(new Promise(() => {}));
      renderPage([scope()]);
      const numbers = await screen.findByTestId('memory-record-stats');
      const strip = within(numbers).getByTestId('memory-stat-strip');
      expect(strip).toHaveAttribute('aria-hidden', 'true');
      expect(strip.querySelectorAll('.animate-pulse')).toHaveLength(8);
      expect(numbers.querySelector('[data-ui="skeleton-rows"]')).toBeNull();
      const summary = screen.getByTestId('memory-reflections');
      expect(within(summary).getByTestId('memory-summary-skeleton')).toBeInTheDocument();
      expect(summary).not.toHaveTextContent('Loading…');
      expect(summary).not.toHaveTextContent('No summary yet');
    });

    it('says plainly that this space has no facts yet, and offers to add one', async () => {
      listFacts.mockResolvedValue({ rows: [], total: 0 });
      renderPage([scope()]);
      const empty = await screen.findByTestId('facts-empty');
      expect(empty).toHaveTextContent('No facts remembered yet');
      expect(empty).toHaveTextContent(
        'Once a key has memory on, Helm notes facts from its conversations. You can also add one yourself.',
      );
      await fireEvent.click(within(empty).getByRole('button', { name: 'Add fact' }));
      expect(goto).toHaveBeenLastCalledWith('?scope=acct%7Cproj-a%7C%7C&add=1', expect.anything());
    });

    it('says what a search found nothing for, and clears it', async () => {
      setMockPage({ path: `${SCOPE_URL}&q=zzz` });
      listFacts.mockResolvedValue({ rows: [], total: 0 });
      renderPage([scope()]);
      const empty = await screen.findByTestId('facts-empty');
      expect(empty).toHaveTextContent('No facts contain “zzz”');
      await fireEvent.click(within(empty).getByRole('button', { name: 'Clear search' }));
      expect(goto).toHaveBeenLastCalledWith(
        '?scope=acct%7Cproj-a%7C%7C',
        expect.objectContaining({ replaceState: true }),
      );
    });

    it('says which status has no facts, and goes back to the active ones', async () => {
      setMockPage({ path: `${SCOPE_URL}&status=archived` });
      listFacts.mockResolvedValue({ rows: [], total: 0 });
      renderPage([scope()]);
      const empty = await screen.findByTestId('facts-empty');
      expect(empty).toHaveTextContent('No archived facts');
      await fireEvent.click(within(empty).getByRole('button', { name: 'Show active facts' }));
      expect(goto).toHaveBeenLastCalledWith(
        '?scope=acct%7Cproj-a%7C%7C',
        expect.objectContaining({ replaceState: true }),
      );
    });

    it('turns a failed load into a plain message with a way to retry', async () => {
      listFacts.mockRejectedValue(new Error('boom'));
      renderPage([scope()]);
      const failed = await screen.findByTestId('facts-error');
      expect(failed).toHaveTextContent('The facts could not be loaded.');
      listFacts.mockResolvedValue({ rows: [fact('f1')], total: 1 });
      await fireEvent.click(within(failed).getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(1));
    });

    it('says the summary could not be loaded, with a retry, instead of "No summary yet"', async () => {
      listReflections.mockRejectedValue(new Error('boom'));
      renderPage([scope()]);
      const failed = await screen.findByTestId('reflections-error');
      expect(failed).toHaveTextContent('The summary could not be loaded.');
      expect(screen.getByTestId('memory-reflections')).not.toHaveTextContent('No summary yet');
      listReflections.mockResolvedValue({ rows: [reflection('r1')], total: 1 });
      await fireEvent.click(within(failed).getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(screen.queryByTestId('reflections-error')).toBeNull());
      expect(screen.getByTestId('memory-summary-body')).toBeInTheDocument();
    });

    it('says the numbers could not be loaded, with a retry, instead of an empty card', async () => {
      getMemoryStats.mockRejectedValue(new Error('boom'));
      renderPage([scope()]);
      const failed = await screen.findByTestId('stats-error');
      expect(failed).toHaveTextContent('The numbers could not be loaded.');
      expect(screen.getByTestId('memory-record-stats')).toContainElement(failed);
      getMemoryStats.mockResolvedValue(stats());
      await fireEvent.click(within(failed).getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(screen.queryByTestId('stats-error')).toBeNull());
      expect(screen.getByTestId('memory-stat-strip')).toBeInTheDocument();
    });

    it('shows a quiet line at the end while more facts are loading', async () => {
      listFacts.mockResolvedValue({ rows: [fact('f1'), fact('f2')], total: 30 });
      renderPage([scope()]);
      await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
      listFacts.mockReturnValue(new Promise(() => {}));
      scrollToEnd();
      expect(await screen.findByTestId('facts-more')).toHaveTextContent('Loading more…');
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
      ).toEqual(['Subject', 'Fact', 'Updated', 'More actions']);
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
      // The subject is shown as text and cannot be changed.
      expect(within(dialog).queryByLabelText(/^subject$/i)).toBeNull();
      expect(within(dialog).getByTestId('fact-subject-readonly')).toHaveTextContent(
        'favorite_color',
      );
    });

    it('deletes from inside the edit dialog: a quiet button at the left leads to the confirmation, Escape closes only that', async () => {
      const user = userEvent.setup();
      deleteFact.mockResolvedValue(undefined);
      setMockPage({ path: `${SCOPE_URL}&fact=f2` });
      renderPage([scope()]);
      const edit = await screen.findByRole('dialog', { name: 'Edit fact' });
      await user.click(within(edit).getByRole('button', { name: 'Delete fact' }));
      const confirm = await screen.findByRole('dialog', { name: 'Delete this fact?' });
      expect(confirm).toHaveTextContent('User prefers blue');
      expect(screen.getAllByRole('dialog')).toHaveLength(2);
      await user.keyboard('{Escape}');
      expect(screen.getAllByRole('dialog')).toHaveLength(1);
      await user.click(within(edit).getByRole('button', { name: 'Delete fact' }));
      const again = await screen.findByRole('dialog', { name: 'Delete this fact?' });
      await user.click(within(again).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(deleteFact).toHaveBeenCalledWith('f2'));
    });

    it('shows the unknown-space page when the space is not in the list and has nothing in it', async () => {
      setMockPage({ path: '/memory?scope=acct%7Cghost%7C%7C' });
      listFacts.mockResolvedValue({ rows: [], total: 0 });
      listReflections.mockResolvedValue({ rows: [], total: 0 });
      getMemoryStats.mockResolvedValue(
        stats({
          storage: {
            threads: 0,
            messages: 0,
            observations: 0,
            facts: 0,
            activeFacts: 0,
            reflections: 0,
            activeReflections: 0,
          },
        }),
      );
      renderPage([scope()]);
      const notFound = await screen.findByTestId('memory-not-found');
      expect(notFound).toHaveTextContent('This memory space was not found');
      // Its card leaves the spacing to the empty state: the same air as the facts empty state.
      expect(screen.getByTestId('memory-not-found-card')).toHaveAttribute('data-padding', 'none');
      expect(within(notFound).getByRole('link', { name: 'Back to memory' })).toHaveAttribute(
        'href',
        '/memory',
      );
      expect(screen.queryByTestId('memory-facts')).toBeNull();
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

    describe('refresh', () => {
      /** Every read stays open until `release()`, so the page can be looked at mid-refresh. */
      function holdReads() {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        listFacts.mockImplementation(async () => {
          await gate;
          return { rows: [fact('f1', { factText: 'Fresh fact' }), fact('f2')], total: 2 };
        });
        listReflections.mockImplementation(async () => {
          await gate;
          return { rows: [reflection('r1', { reflectionText: 'Fresh summary' })], total: 1 };
        });
        return release;
      }
      async function openSpace() {
        renderPage([scope()]);
        await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(2));
        await screen.findByText('The user is a backend engineer working on a gateway.');
      }

      it('keeps the summary and the facts on screen while it reads, then shows the new data', async () => {
        await openSpace();
        const row = screen.getAllByTestId('fact-row')[0];
        const release = holdReads();
        listFacts.mockClear();
        await fireEvent.click(screen.getByTestId('refresh-now'));
        await waitFor(() => expect(listFacts).toHaveBeenCalled());
        expect(row.isConnected).toBe(true);
        expect(screen.queryByTestId('facts-skeleton')).toBeNull();
        expect(
          screen.getByText('The user is a backend engineer working on a gateway.'),
        ).toBeInTheDocument();
        release();
        await screen.findByText('Fresh fact');
        await screen.findByText('Fresh summary');
        expect(row.isConnected).toBe(true);
      });

      it('re-reads every batch already scrolled in, not only the first', async () => {
        listFacts.mockImplementation(async (q: { limit: number; offset: number }) => ({
          rows: Array.from({ length: Math.min(q.limit, 60 - q.offset) }, (_, i) =>
            fact(`f${q.offset + i}`),
          ),
          total: 60,
        }));
        renderPage([scope()]);
        await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(25));
        scrollToEnd();
        await waitFor(() => expect(screen.getAllByTestId('fact-row')).toHaveLength(50));
        listFacts.mockClear();
        await fireEvent.click(screen.getByTestId('refresh-now'));
        await waitFor(() =>
          expect(listFacts).toHaveBeenCalledWith(expect.objectContaining({ offset: 0, limit: 50 })),
        );
        expect(screen.getAllByTestId('fact-row')).toHaveLength(50);
      });

      it('never closes an open fact or drops what was typed in it', async () => {
        setMockPage({ path: `${SCOPE_URL}&fact=f1` });
        await openSpace();
        const dialog = await screen.findByRole('dialog');
        const text = within(dialog).getByDisplayValue('User prefers blue');
        await fireEvent.input(text, { target: { value: 'Half-typed' } });
        listFacts.mockResolvedValue({ rows: [fact('f9')], total: 1 });
        getMemoryStats.mockClear();
        await fireEvent.click(screen.getByTestId('refresh-now'));
        await waitFor(() => expect(getMemoryStats).toHaveBeenCalled());
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(text.isConnected).toBe(true);
        expect(text).toHaveValue('Half-typed');
      });

      it('keeps the last summary when a refresh fails, and says so', async () => {
        await openSpace();
        listReflections.mockRejectedValue(new Error('boom'));
        await fireEvent.click(screen.getByTestId('refresh-now'));
        await screen.findByText('The summary could not be loaded.');
        expect(
          screen.getByText('The user is a backend engineer working on a gateway.'),
        ).toBeInTheDocument();
      });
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

    it('shows the project summary as paragraphs with only "Last updated …" (the count is in the numbers above, never a version), and edit / delete in the header', async () => {
      renderPage([scope()]);
      const text = await screen.findByText('The user is a backend engineer working on a gateway.');
      const section = screen.getByTestId('memory-reflections');
      expect(section).toContainElement(text);
      expect(section).toHaveTextContent(/last updated/i);
      expect(section.textContent).not.toMatch(/updated 3 times/i);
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

    it('says "not found" for an unknown key, with a way back', async () => {
      resolveKey.mockRejectedValue(new Error('key not found'));
      setMockPage({ path: '/memory?key=ghost' });
      renderPage([scope()]);
      await waitFor(() => expect(resolveKey).toHaveBeenCalledWith('ghost'));
      const notFound = await screen.findByTestId('memory-not-found');
      expect(notFound).toHaveTextContent('This memory space was not found');
      expect(within(notFound).getByRole('link', { name: 'Back to memory' })).toHaveAttribute(
        'href',
        '/memory',
      );
    });
  });
});
