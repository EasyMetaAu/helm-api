import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { chooseValue, shownLabel } from '$lib/test/select';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Policy } from '$lib/api/policies.js';
import { resetMockPage, setMockPage } from '$lib/test/app-stores.mock';
import PoliciesPage from './+page.svelte';

// The page consumes data from `load` (mocked via the `data` prop) and writes
// through the `savePolicies` API client, which we mock here. The page owns NO
// matching logic — order is priority (first-match), enforced by the ordered PUT.
const savePolicies = vi.fn();
vi.mock('$lib/api/policies.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/api/policies.js')>();
  return { ...actual, savePolicies: (...args: unknown[]) => savePolicies(...args) };
});

function policy(overrides: Partial<Policy> = {}): Policy {
  return { match: { task_type: 'chat' }, use_lane: 'balanced', ...overrides };
}

function renderPage(policies: Policy[]) {
  return render(PoliciesPage, { data: { policies } });
}

async function firePointer(
  target: Document | Node | Element | Window,
  type: string,
  init: { button?: number; clientY: number; pointerId?: number },
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { pointerId: 1, ...init });
  await fireEvent(target, event);
}

describe('policies page', () => {
  beforeEach(() => {
    savePolicies.mockReset();
    savePolicies.mockImplementation((list: Policy[]) => Promise.resolve(list));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders the policies in order with 1-based priority numbers', () => {
    renderPage([
      policy({ match: { task_type: 'coding' } }),
      policy({ match: { complexity: 'complex' } }),
      policy({ match: {} }),
    ]);
    const rows = screen.getAllByTestId('policy-row');
    expect(rows).toHaveLength(3);
    const indices = screen.getAllByTestId('policy-index').map((el) => el.textContent?.trim());
    expect(indices).toEqual(['1', '2', '3']);
  });

  it('makes the first-match semantics visible (no scoring language)', () => {
    renderPage([policy()]);
    const explainer = screen.getByTestId('first-match-explainer');
    expect(explainer.textContent ?? '').toMatch(/first[- ]?match|top to bottom/i);
    expect(explainer.textContent ?? '').not.toMatch(/score|scoring/i);
  });

  it('sits on the v3 canvas: a Rules card with its count and rows, next to a card that explains first match', () => {
    renderPage([policy(), policy({ match: { task_type: 'math' } })]);
    expect(screen.getByTestId('policies-page')).toHaveAttribute('data-canvas', 'true');
    const heading = screen.getByRole('heading', { name: 'Rules', level: 2 });
    const rules = heading.closest('[data-ui="card"]') as HTMLElement;
    expect(rules).not.toBeNull();
    expect(within(rules).getByTestId('policies-count')).toHaveTextContent(/^2 rules$/);
    expect(within(rules).getAllByTestId('policy-row')).toHaveLength(2);
    expect(within(rules).getByRole('button', { name: /add policy/i })).toBeInTheDocument();
    // The explanation is a muted paragraph in its own card, in the same grid.
    const explainer = screen.getByTestId('first-match-explainer');
    expect(explainer.tagName).toBe('P');
    expect(explainer.className).toContain('text-ink-muted');
    const note = explainer.closest('[data-ui="card"]') as HTMLElement;
    expect(note).not.toBeNull();
    expect(note).not.toBe(rules);
    expect(note.parentElement).toBe(rules.parentElement);
    expect(rules.parentElement?.classList.contains('ui-card-grid')).toBe(true);
  });

  it('sizes the condition and lane columns to the longest row, shared by every row (aligned, no wide gaps)', async () => {
    renderPage([
      policy({ match: { task_type: 'coding', complexity: 'complex' }, use_lane: 'premium' }),
      policy({ match: { task_type: 'chat' }, use_lane: 'balanced' }),
    ]);
    const list = screen.getAllByTestId('policy-row')[0].parentElement as HTMLElement;
    const cond = Number.parseFloat(list.style.getPropertyValue('--policy-cond'));
    const lane = Number.parseFloat(list.style.getPropertyValue('--policy-lane'));
    // "When Coding · Complex" is 21 characters: the column fits it, but is not a fixed share.
    expect(cond).toBeGreaterThanOrEqual(21);
    expect(cond).toBeLessThanOrEqual(34);
    expect(lane).toBeGreaterThanOrEqual('premium'.length);
    expect(lane).toBeLessThanOrEqual(30);
    expect(list.style.getPropertyValue('--policy-cond')).toMatch(/ch$/);
    // Every row's summary is the shared grid that reads the same two variables.
    for (const summary of screen.getAllByTestId('policy-summary')) {
      expect(summary.classList.contains('policy-summary')).toBe(true);
    }
    const css = readFileSync(join(__dirname, '../../app.css'), 'utf8');
    expect(css).toContain('var(--policy-cond');
    expect(css).toContain('var(--policy-lane');
  });

  it('shows an empty list as one muted sentence with the way forward, not a dashed box', () => {
    renderPage([]);
    const empty = screen.getByTestId('policies-empty');
    expect(empty).toHaveTextContent('No policies yet');
    expect(empty.className).not.toMatch(/empty-state|border-dashed/);
    expect(screen.getByRole('button', { name: /add policy/i })).toBeInTheDocument();
  });

  it("editing a row's match and saving PUTs the whole ordered list", async () => {
    renderPage([policy({ match: { task_type: 'chat' } })]);
    await chooseValue(screen.getByLabelText(/task type/i), 'coding');
    await fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(savePolicies).toHaveBeenCalledTimes(1));
    const sent = savePolicies.mock.calls[0][0] as Policy[];
    expect(sent[0].match.task_type).toBe('coding');
  });

  it('adding a row grows the list by one', async () => {
    renderPage([policy()]);
    expect(screen.getAllByTestId('policy-row')).toHaveLength(1);
    await fireEvent.click(screen.getByRole('button', { name: /add policy/i }));
    expect(screen.getAllByTestId('policy-row')).toHaveLength(2);
  });

  it('dragging a row changes the visible order and saved array order', async () => {
    renderPage([
      policy({ match: { task_type: 'coding' }, use_lane: 'coding' }),
      policy({ match: { task_type: 'math' }, use_lane: 'premium' }),
    ]);
    let rows = screen.getAllByTestId('policy-row');
    const dragHandle = within(rows[1]).getByRole('button', { name: /drag to reorder/i });

    await fireEvent.dragStart(dragHandle);
    await fireEvent.dragOver(rows[0]);
    await fireEvent.drop(rows[0]);

    rows = screen.getAllByTestId('policy-row');
    expect(shownLabel(within(rows[0]).getByLabelText(/task type/i))).toBe('Math');
    expect(shownLabel(within(rows[1]).getByLabelText(/task type/i))).toBe('Coding');

    await fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(savePolicies).toHaveBeenCalledTimes(1));
    const sent = savePolicies.mock.calls[0][0] as Policy[];
    expect(sent.map((p) => p.match.task_type)).toEqual(['math', 'coding']);
  });

  it('auto-scrolls and continues reordering while pointer dragging near the list edge', async () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) =>
      window.setTimeout(() => callback(0), 16),
    );
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((handle) =>
      window.clearTimeout(handle),
    );

    const main = document.createElement('main');
    let scrollTop = 0;
    Object.defineProperty(main, 'clientHeight', { configurable: true, value: 300 });
    Object.defineProperty(main, 'scrollHeight', { configurable: true, value: 900 });
    Object.defineProperty(main, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    main.getBoundingClientRect = () =>
      ({ top: 0, bottom: 300, height: 300, left: 0, right: 600, width: 600 }) as DOMRect;
    const scrollBy = vi.fn((optionsOrX?: ScrollToOptions | number, y?: number) => {
      scrollTop += typeof optionsOrX === 'number' ? Number(y ?? 0) : Number(optionsOrX?.top ?? 0);
    });
    main.scrollBy = scrollBy as unknown as typeof main.scrollBy;
    document.body.append(main);

    render(PoliciesPage, {
      target: main,
      props: {
        data: {
          policies: [
            policy({ match: { task_type: 'coding' }, use_lane: 'coding' }),
            policy({ match: { task_type: 'math' }, use_lane: 'premium' }),
            policy({ match: { task_type: 'chat' }, use_lane: 'economy' }),
          ],
        },
      },
    });

    const rowRect = (row: HTMLElement): DOMRect => {
      const rows = Array.from(document.querySelectorAll('[data-testid="policy-row"]'));
      const index = rows.indexOf(row);
      const top = 80 + index * 100 - scrollTop;
      return { top, bottom: top + 80, height: 80, left: 0, right: 600, width: 600 } as DOMRect;
    };

    for (const row of screen.getAllByTestId('policy-row')) {
      row.getBoundingClientRect = () => rowRect(row);
    }

    const rows = screen.getAllByTestId('policy-row');
    const firstHandle = within(rows[0]).getByRole('button', { name: /drag to reorder/i });
    firstHandle.getBoundingClientRect = () =>
      ({ top: 96, bottom: 128, height: 32, left: 16, right: 48, width: 32 }) as DOMRect;

    await firePointer(firstHandle, 'pointerdown', { button: 0, clientY: 112 });
    await firePointer(window, 'pointermove', { clientY: 280 });
    await vi.advanceTimersByTimeAsync(80);
    await firePointer(window, 'pointerup', { clientY: 280 });

    expect(scrollBy).toHaveBeenCalled();
    expect(scrollTop).toBeGreaterThan(0);
    const nextRows = screen.getAllByTestId('policy-row');
    expect(shownLabel(within(nextRows[0]).getByLabelText(/task type/i))).toBe('Math');
    expect(
      nextRows.map((row) => within(row).getByTestId('policy-index').textContent?.trim()),
    ).toEqual(['1', '2', '3']);
  });

  it('on save failure shows an error and keeps the pre-save list (fail-closed, no dirty write)', async () => {
    savePolicies.mockRejectedValue(new Error('400 invalid policies'));
    renderPage([policy({ match: { task_type: 'coding' } })]);

    await chooseValue(screen.getByLabelText(/task type/i), 'math');
    await fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    // still exactly one row; the page did not crash or duplicate
    expect(screen.getAllByTestId('policy-row')).toHaveLength(1);
  });
});

describe('policies page edit shell', () => {
  beforeEach(() => {
    savePolicies.mockReset();
    savePolicies.mockImplementation((list: Policy[]) => Promise.resolve(list));
  });

  it('has no save bar and no floating buttons until something changes', () => {
    renderPage([policy()]);
    expect(screen.queryByTestId('save-bar')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^save$/i })).not.toBeInTheDocument();
    // "Add policy" is part of the list, not a fixed overlay.
    const add = screen.getByRole('button', { name: /add policy/i });
    expect(add.closest('.fixed')).toBeNull();
  });

  it('counts edits, additions, removals and a new order', async () => {
    renderPage([
      policy({ match: { task_type: 'coding' } }),
      policy({ match: { task_type: 'math' } }),
      policy({ match: { task_type: 'chat' } }),
    ]);
    const count = () => screen.getByTestId('save-bar-count').textContent?.trim();
    await chooseValue(screen.getAllByLabelText(/task type/i)[0], 'writing');
    expect(count()).toBe('1 unsaved change');
    await fireEvent.click(screen.getByRole('button', { name: /add policy/i }));
    expect(count()).toBe('2 unsaved changes');
    await fireEvent.click(
      within(screen.getAllByTestId('policy-row')[3]).getByRole('button', { name: /remove/i }),
    );
    expect(count()).toBe('1 unsaved change');
    await fireEvent.keyDown(
      within(screen.getAllByTestId('policy-row')[2]).getByRole('button', {
        name: /drag to reorder/i,
      }),
      { key: 'ArrowUp' },
    );
    expect(count()).toBe('2 unsaved changes');
  });

  it('a rule that was just added starts open for editing', async () => {
    renderPage([policy()]);
    await fireEvent.click(screen.getByRole('button', { name: /add policy/i }));
    const bodies = screen.getAllByTestId('policy-body');
    expect(bodies[0]).toHaveAttribute('hidden');
    expect(bodies[1]).not.toHaveAttribute('hidden');
  });

  it('Discard restores the saved rules and order without calling the API', async () => {
    renderPage([
      policy({ match: { task_type: 'coding' }, use_lane: 'coding' }),
      policy({ match: { task_type: 'math' }, use_lane: 'premium' }),
    ]);
    await fireEvent.keyDown(
      within(screen.getAllByTestId('policy-row')[1]).getByRole('button', {
        name: /drag to reorder/i,
      }),
      { key: 'ArrowUp' },
    );
    await fireEvent.click(
      within(screen.getAllByTestId('policy-row')[0]).getByRole('button', { name: /remove/i }),
    );
    await fireEvent.click(screen.getByRole('button', { name: /^discard$/i }));

    const rows = screen.getAllByTestId('policy-row');
    expect(rows).toHaveLength(2);
    expect(shownLabel(within(rows[0]).getByLabelText(/task type/i))).toBe('Coding');
    expect(shownLabel(within(rows[1]).getByLabelText(/task type/i))).toBe('Math');
    expect(screen.queryByTestId('save-bar')).not.toBeInTheDocument();
    expect(savePolicies).not.toHaveBeenCalled();
  });

  it('after Save the bar says Saved and the saved list is the new baseline', async () => {
    renderPage([policy({ match: { task_type: 'chat' } })]);
    await chooseValue(screen.getByLabelText(/task type/i), 'coding');
    await fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(screen.getByTestId('policies-saved')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /^save$/i })).not.toBeInTheDocument();
    await fireEvent.click(screen.getByRole('button', { name: /add policy/i }));
    expect(screen.getByTestId('save-bar-count')).toHaveTextContent('1 unsaved change');
  });
});

describe('policies page deep link (?rule=)', () => {
  beforeEach(() => resetMockPage());

  const rules = [
    policy({ id: 'rule-a' }),
    policy({ id: 'rule-b', match: { task_type: 'coding' } }),
    policy({ match: { task_type: 'math' } }),
  ];
  const highlighted = () =>
    screen
      .getAllByTestId('policy-row')
      .map((row) => row.getAttribute('data-highlighted') === 'true');

  it('highlights the rule whose id the request detail linked to', () => {
    setMockPage({ path: '/policies?rule=rule-b' });
    renderPage(rules);
    expect(highlighted()).toEqual([false, true, false]);
  });

  it('reads a number as the rule position when no rule has that id', () => {
    setMockPage({ path: '/policies?rule=3' });
    renderPage(rules);
    expect(highlighted()).toEqual([false, false, true]);
  });

  it('highlights nothing without the param or for an unknown rule', () => {
    setMockPage({ path: '/policies?rule=missing' });
    renderPage(rules);
    expect(highlighted()).toEqual([false, false, false]);
  });
});
