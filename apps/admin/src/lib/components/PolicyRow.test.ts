import { cleanup, fireEvent, render, screen, within } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import {
  COMPLEXITY_OPTIONS,
  type Policy,
  REASONING_EFFORTS,
  TASK_TYPE_OPTIONS,
} from '$lib/api/policies.js';
import { chooseValue, readOptions, shownLabel } from '$lib/test/select';
import PolicyRow from './PolicyRow.svelte';

function makePolicy(overrides: Partial<Policy> = {}): Policy {
  return { match: {}, use_lane: 'balanced', ...overrides };
}

const LANES = ['economy', 'balanced', 'premium', 'coding'];

describe('PolicyRow', () => {
  it('shows the priority index passed in (1-based ordering)', () => {
    render(PolicyRow, {
      policy: makePolicy(),
      index: 0,
      total: 3,
      lanes: LANES,
      onchange: vi.fn(),
      onremove: vi.fn(),
      onmove: vi.fn(),
    });
    expect(screen.getByTestId('policy-index')).toHaveTextContent('1');
  });

  it('summarises the rule as one readable sentence instead of repeating the ordering hint', () => {
    render(PolicyRow, {
      policy: makePolicy({
        match: { task_type: 'coding', complexity: 'simple', needs_json: true },
        use_lane: 'economy',
        reasoning_effort: 'low',
      }),
      index: 1,
      total: 3,
      lanes: LANES,
      onchange: vi.fn(),
      onremove: vi.fn(),
      onmove: vi.fn(),
    });
    const summary = screen.getByTestId('policy-summary');
    // Plain-language labels, not the stored values ("Coding", not "coding").
    expect(summary).toHaveTextContent('When Coding · Simple');
    expect(summary).toHaveTextContent('→ economy');
    expect(summary).toHaveTextContent('JSON');
    expect(summary).toHaveTextContent('Reasoning effort Low');
    expect(screen.queryByText(/first match wins/i)).toBeNull();
  });

  it('is a flat hairline row, not a bordered card', () => {
    render(PolicyRow, {
      policy: makePolicy({ match: { task_type: 'coding' } }),
      index: 0,
      total: 2,
      lanes: LANES,
      onchange: vi.fn(),
      onremove: vi.fn(),
      onmove: vi.fn(),
    });
    const row = screen.getByTestId('policy-row');
    expect(row.className).not.toMatch(/(^|\s)card(\s|$)/);
    expect(row.className).toContain('border-b');
    expect(row.className).not.toMatch(/rounded/);
  });

  it('opens the editor from a click anywhere on the row, not only on the summary text', async () => {
    render(PolicyRow, {
      policy: makePolicy({ match: { task_type: 'coding' } }),
      index: 0,
      total: 2,
      lanes: LANES,
      onchange: vi.fn(),
      onremove: vi.fn(),
      onmove: vi.fn(),
    });
    const toggle = screen.getByTestId('policy-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await fireEvent.click(screen.getByTestId('policy-header'));
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    // A click on a control inside the row keeps its own job: it does not toggle the editor.
    const onremove = vi.fn();
    cleanup();
    render(PolicyRow, {
      policy: makePolicy({ match: { task_type: 'coding' } }),
      index: 0,
      total: 2,
      lanes: LANES,
      onchange: vi.fn(),
      onremove,
      onmove: vi.fn(),
    });
    await fireEvent.click(screen.getByRole('button', { name: /remove/i }));
    expect(onremove).toHaveBeenCalledWith(0);
    expect(screen.getByTestId('policy-toggle')).toHaveAttribute('aria-expanded', 'false');
  });

  it('starts as a one-line row and opens the editor when the summary is clicked', async () => {
    render(PolicyRow, {
      policy: makePolicy({ match: { task_type: 'coding' } }),
      index: 0,
      total: 1,
      lanes: LANES,
      onchange: vi.fn(),
      onremove: vi.fn(),
      onmove: vi.fn(),
    });
    const toggle = screen.getByTestId('policy-toggle');
    const body = screen.getByTestId('policy-body');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(body).toHaveAttribute('hidden');
    await fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(body).not.toHaveAttribute('hidden');
    await fireEvent.click(toggle);
    expect(body).toHaveAttribute('hidden');
  });

  it('opens straight away for a new rule and for the rule a request detail linked to', () => {
    const { unmount } = render(PolicyRow, {
      policy: makePolicy(),
      index: 0,
      total: 1,
      lanes: LANES,
      open: true,
      onchange: vi.fn(),
      onremove: vi.fn(),
      onmove: vi.fn(),
    });
    expect(screen.getByTestId('policy-body')).not.toHaveAttribute('hidden');
    unmount();
    render(PolicyRow, {
      policy: makePolicy(),
      index: 0,
      total: 1,
      lanes: LANES,
      highlight: true,
      onchange: vi.fn(),
      onremove: vi.fn(),
      onmove: vi.fn(),
    });
    expect(screen.getByTestId('policy-body')).not.toHaveAttribute('hidden');
  });

  it('shows no JSON or effort badge for a rule that sets neither', () => {
    render(PolicyRow, {
      policy: makePolicy({ match: { task_type: 'chat' } }),
      index: 0,
      total: 1,
      lanes: LANES,
      onchange: vi.fn(),
      onremove: vi.fn(),
      onmove: vi.fn(),
    });
    const summary = screen.getByTestId('policy-summary');
    expect(summary).not.toHaveTextContent('JSON');
    expect(summary).not.toHaveTextContent('Reasoning effort');
  });

  it('keeps the catch-all warning visible while the card is collapsed', () => {
    render(PolicyRow, {
      policy: makePolicy({ match: {} }),
      index: 0,
      total: 2,
      lanes: LANES,
      onchange: vi.fn(),
      onremove: vi.fn(),
      onmove: vi.fn(),
    });
    expect(screen.getByTestId('policy-body')).toHaveAttribute('hidden');
    expect(screen.getByTestId('catch-all-warning')).toBeVisible();
  });

  it('edits match.task_type and match.complexity into the change payload', async () => {
    const onchange = vi.fn();
    render(PolicyRow, {
      policy: makePolicy(),
      index: 0,
      total: 1,
      lanes: LANES,
      onchange,
      onremove: vi.fn(),
      onmove: vi.fn(),
    });

    await chooseValue(screen.getByLabelText(/task type/i), 'coding');
    await chooseValue(screen.getByLabelText(/complexity/i), 'complex');

    const last = onchange.mock.calls.at(-1)?.[0] as Policy;
    expect(last.match.task_type).toBe('coding');
    expect(last.match.complexity).toBe('complex');
  });

  it('task_type / complexity dropdowns offer exactly the docs/03 + server enum sets (no free text)', async () => {
    render(PolicyRow, {
      policy: makePolicy(),
      index: 0,
      total: 1,
      lanes: LANES,
      onchange: vi.fn(),
      onremove: vi.fn(),
      onmove: vi.fn(),
    });

    const taskSelect = screen.getByLabelText(/task type/i);
    const taskOptions = (await readOptions(taskSelect)).filter((o) => o.value !== ''); // "" = unset/any
    expect(taskOptions.map((o) => o.value)).toEqual([...TASK_TYPE_OPTIONS]);
    // Stored values never show: every option has a plain-language label.
    for (const option of taskOptions) expect(option.label).not.toBe(option.value);

    const complexitySelect = screen.getByLabelText(/complexity/i);
    const complexityOptions = (await readOptions(complexitySelect)).filter((o) => o.value !== '');
    expect(complexityOptions.map((o) => o.value)).toEqual([...COMPLEXITY_OPTIONS]);

    // it must be a closed-list control (combobox), not a free-text input
    expect(taskSelect).toHaveAttribute('role', 'combobox');
    expect(complexitySelect).toHaveAttribute('role', 'combobox');
  });

  it('force-lane select updates use_lane (no max_lane cap)', async () => {
    const onchange = vi.fn();
    render(PolicyRow, {
      policy: makePolicy({ use_lane: 'balanced' }),
      index: 0,
      total: 1,
      lanes: LANES,
      onchange,
      onremove: vi.fn(),
      onmove: vi.fn(),
    });

    // the retired max_lane "cap" select is gone.
    expect(screen.queryByLabelText(/max lane/i)).toBeNull();

    await chooseValue(screen.getByLabelText(/use lane/i), 'premium');
    const last = onchange.mock.calls.at(-1)?.[0] as Policy;
    expect(last.use_lane).toBe('premium');
  });

  it('reasoning-effort select offers the lane options and updates reasoning_effort', async () => {
    const onchange = vi.fn();
    render(PolicyRow, {
      policy: makePolicy({ reasoning_effort: 'medium' }),
      index: 0,
      total: 1,
      lanes: LANES,
      onchange,
      onremove: vi.fn(),
      onmove: vi.fn(),
    });

    const select = screen.getByLabelText(/policy reasoning effort/i);
    const options = (await readOptions(select)).filter((o) => o.value !== '');
    expect(options.map((o) => o.value)).toEqual([...REASONING_EFFORTS]);
    // Stored values (xhigh, minimal …) never show: plain-language labels.
    expect(options.map((o) => o.label)).toContain('Extra high');
    expect(shownLabel(select)).toBe('Medium');

    await chooseValue(select, 'xhigh');
    const last = onchange.mock.calls.at(-1)?.[0] as Policy;
    expect(last.reasoning_effort).toBe('xhigh');
  });

  it('empty match is flagged as a catch-all (warns it swallows later rules)', () => {
    render(PolicyRow, {
      policy: makePolicy({ match: {} }),
      index: 0,
      total: 3,
      lanes: LANES,
      onchange: vi.fn(),
      onremove: vi.fn(),
      onmove: vi.fn(),
    });
    expect(screen.getByTestId('catch-all-warning')).toBeInTheDocument();
  });

  it('shows one drag handle for reordering instead of separate up/down buttons', () => {
    render(PolicyRow, {
      policy: makePolicy(),
      index: 1,
      total: 3,
      lanes: LANES,
      onchange: vi.fn(),
      onremove: vi.fn(),
      onmove: vi.fn(),
    });
    const row = screen.getByTestId('policy-row');
    expect(within(row).getByRole('button', { name: /drag to reorder/i })).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: /move up/i })).toBeNull();
    expect(within(row).queryByRole('button', { name: /move down/i })).toBeNull();
  });

  it('drag handle supports keyboard reordering and remove still calls its callback', async () => {
    const onremove = vi.fn();
    const onmove = vi.fn();
    render(PolicyRow, {
      policy: makePolicy(),
      index: 1,
      total: 3,
      lanes: LANES,
      onchange: vi.fn(),
      onremove,
      onmove,
    });
    const row = screen.getByTestId('policy-row');
    await fireEvent.keyDown(within(row).getByRole('button', { name: /drag to reorder/i }), {
      key: 'ArrowUp',
    });
    expect(onmove).toHaveBeenCalledWith(1, 0);
    await fireEvent.click(within(row).getByRole('button', { name: /remove/i }));
    expect(onremove).toHaveBeenCalledWith(1);
  });
});
