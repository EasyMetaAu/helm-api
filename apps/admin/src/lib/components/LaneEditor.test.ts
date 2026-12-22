import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import type { Lane } from '$lib/api/lanes.js';
import { setAccountPrivacy } from '$lib/account-privacy';
import LaneEditor from './LaneEditor.svelte';

function makeLane(overrides: Partial<Lane> = {}): Lane {
  return {
    name: 'coding',
    purpose: 'Coding tasks',
    primary: 'best_code_model',
    fallback: ['premium', 'balanced'],
    constraints: { require_tools: false, require_json: false, max_latency_ms: null },
    ...overrides,
  };
}

describe('LaneEditor', () => {
  it('hides account names in model suggestions while privacy mode is on', () => {
    setAccountPrivacy(true);
    try {
      const { container } = render(LaneEditor, {
        lane: makeLane(),
        onchange: vi.fn(),
        models: [{ alias: 'openai-codex/gpt-test', accounts: ['demo@example.test'] }],
      });
      const option = container.querySelector('option[value="openai-codex/gpt-test"]');
      expect(option).toHaveAttribute('label', 'openai-codex');
    } finally {
      setAccountPrivacy(false);
    }
  });

  it('renders name (read-only), primary and ordered fallback', () => {
    render(LaneEditor, { lane: makeLane(), onchange: vi.fn() });

    expect(screen.getByText('coding')).toBeInTheDocument();
    const primary = screen.getByLabelText(/primary/i) as HTMLInputElement;
    expect(primary.value).toBe('best_code_model');

    const items = screen.getAllByTestId('fallback-item');
    expect(items.map((el) => el.textContent)).toEqual(
      expect.arrayContaining([expect.stringContaining('premium')]),
    );
    // ordered: premium before balanced
    const idxPremium = items.findIndex((el) => el.textContent?.includes('premium'));
    const idxBalanced = items.findIndex((el) => el.textContent?.includes('balanced'));
    expect(idxPremium).toBeLessThan(idxBalanced);
  });

  // The models of the lane in the order they are tried, read from the card's candidate list.
  const chainModels = () =>
    within(screen.getByTestId('lane-chain'))
      .getAllByTestId('candidate-model')
      .map((el) => el.textContent);

  it('is one v3 card (name, candidate list, effort) that opens the editor from its Edit button', async () => {
    render(LaneEditor, {
      lane: makeLane({ reasoning_effort: 'high' }),
      onchange: vi.fn(),
    });
    const card = screen.getByTestId('lane-card');
    expect(card).toHaveAttribute('data-ui', 'card');
    expect(card.querySelector('details, summary')).toBeNull();
    const summary = within(card).getByTestId('lane-summary');
    expect(summary).toHaveAttribute('aria-expanded', 'false');
    expect(summary).toHaveTextContent('Edit');
    // primary → fallbacks as a vertical ordered list; the first row is the primary one
    const chain = within(card).getByTestId('lane-chain');
    expect(chain.tagName).toBe('OL');
    expect(chainModels()).toEqual(['best_code_model', 'premium', 'balanced']);
    const rows = within(chain).getAllByTestId('lane-candidate');
    expect(rows[0]).toHaveAttribute('data-primary', 'true');
    expect(rows[1]).not.toHaveAttribute('data-primary');
    // The primary row is marked by the shared selected surface, a filled disc and a word;
    // every row keeps the same light frame border (no ink border).
    expect(rows[0]).toHaveClass('bg-neutral-soft', 'border-border-frame');
    expect(rows[1]).toHaveClass('bg-surface', 'border-border-frame');
    expect(rows[0].className).not.toMatch(/border-ink/);
    expect(within(rows[0] as HTMLElement).getByText('Primary')).toBeInTheDocument();
    // The stored value (`high`) never shows; the plain-language label does.
    const effort = within(card).getByTestId('lane-effort');
    expect(effort).toHaveTextContent('Reasoning effort High');
    expect(effort.textContent).not.toMatch(/\bhigh\b/);
    // The lane name stays a heading so pages/e2e can scope a card by it.
    expect(within(card).getByRole('heading', { name: 'coding' })).toBeInTheDocument();
    await fireEvent.click(summary);
    expect(summary).toHaveAttribute('aria-expanded', 'true');
    expect(summary).toHaveTextContent('Done');
    expect(within(card).getByTestId('lane-editor')).not.toHaveClass('hidden');
  });

  it('draws each model with its provider logo, provider and model; a lane reference wears a Lane chip', () => {
    render(LaneEditor, {
      lane: makeLane({ primary: 'anthropic/claude-opus-4-1', fallback: ['premium'] }),
      laneNames: ['coding', 'premium'],
      onchange: vi.fn(),
    });
    const rows = within(screen.getByTestId('lane-chain')).getAllByTestId('lane-candidate');
    expect(rows[0]).toHaveTextContent('anthropic');
    expect(rows[0]).toHaveTextContent('claude-opus-4-1');
    expect(rows[0].querySelector('[data-ui="brand-icon"]')).not.toBeNull();
    expect(rows[1]).toHaveTextContent('Lane');
  });

  it('keeps the editor fields mounted while closed, so edits and reads still work', () => {
    render(LaneEditor, { lane: makeLane(), onchange: vi.fn() });
    expect(screen.getByTestId('lane-editor')).toHaveClass('hidden');
    expect(screen.getByLabelText(/primary/i)).toHaveValue('best_code_model');
  });

  it('opens when a click lands anywhere on the row, not only on the name', async () => {
    render(LaneEditor, { lane: makeLane(), onchange: vi.fn() });
    const summary = screen.getByTestId('lane-summary');
    await fireEvent.click(screen.getByTestId('lane-chain'));
    expect(summary).toHaveAttribute('aria-expanded', 'true');
    await fireEvent.click(screen.getByTestId('lane-chain'));
    expect(summary).toHaveAttribute('aria-expanded', 'false');
  });

  it('starts expanded when asked to (e.g. a lane with a validation error)', () => {
    render(LaneEditor, { lane: makeLane(), onchange: vi.fn(), open: true });
    expect(screen.getByTestId('lane-summary')).toHaveAttribute('aria-expanded', 'true');
  });

  it('shows the first four models of a long chain and a +N button that expands the rest inline', async () => {
    render(LaneEditor, {
      lane: makeLane({ primary: 'm1', fallback: ['m2', 'm3', 'm4', 'm5', 'm6'] }),
      onchange: vi.fn(),
    });
    const chain = screen.getByTestId('lane-chain');
    expect(chainModels()).toEqual(['m1', 'm2', 'm3', 'm4']);
    const more = screen.getByRole('button', { name: 'Show 2 more models' });
    expect(more).toHaveTextContent('+2');
    expect(more).toHaveAttribute('aria-expanded', 'false');

    await fireEvent.click(more);
    expect(chainModels()).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6']);
    // It expands the chain only; the editor stays closed.
    expect(screen.getByTestId('lane-summary')).toHaveAttribute('aria-expanded', 'false');

    await fireEvent.click(screen.getByRole('button', { name: 'Show fewer models' }));
    expect(chainModels()).toEqual(['m1', 'm2', 'm3', 'm4']);
    expect(chain).not.toHaveTextContent('m5');
  });

  it('has no +N button when the whole chain fits in four names', () => {
    render(LaneEditor, {
      lane: makeLane({ primary: 'm1', fallback: ['m2', 'm3', 'm4'] }),
      onchange: vi.fn(),
    });
    expect(screen.queryByTestId('lane-chain-more')).not.toBeInTheDocument();
  });

  it('keeps the chain current as the primary and fallbacks are edited', async () => {
    render(LaneEditor, { lane: makeLane({ fallback: ['premium'] }), onchange: vi.fn() });
    await fireEvent.input(screen.getByLabelText(/primary/i), { target: { value: 'new_model' } });
    expect(chainModels()).toEqual(['new_model', 'premium']);
    await fireEvent.input(screen.getByTestId('fallback-add-input'), {
      target: { value: 'economy' },
    });
    await fireEvent.click(screen.getByRole('button', { name: /add fallback/i }));
    expect(chainModels()).toEqual(['new_model', 'premium', 'economy']);
  });

  it('emits the complete lane when primary changes', async () => {
    const onchange = vi.fn();
    render(LaneEditor, { lane: makeLane(), onchange });

    const primary = screen.getByLabelText(/primary/i) as HTMLInputElement;
    await fireEvent.input(primary, { target: { value: 'new_code_model' } });

    expect(onchange).toHaveBeenCalledTimes(1);
    expect(onchange.mock.calls[0][0].primary).toBe('new_code_model');
  });

  it('adds and removes a fallback entry, preserving order in emitted state', async () => {
    const onchange = vi.fn();
    render(LaneEditor, { lane: makeLane({ fallback: ['premium'] }), onchange });

    await fireEvent.input(screen.getByTestId('fallback-add-input'), {
      target: { value: 'economy' },
    });
    await fireEvent.click(screen.getByRole('button', { name: /add fallback/i }));
    expect(screen.getAllByTestId('fallback-item')).toHaveLength(2);

    expect(onchange.mock.lastCall?.[0].fallback).toEqual(['premium', 'economy']);

    // remove the first
    onchange.mockClear();
    const firstItem = screen.getAllByTestId('fallback-item')[0];
    await fireEvent.click(within(firstItem).getByRole('button', { name: /remove/i }));
    expect(screen.getAllByTestId('fallback-item')).toHaveLength(1);
    expect(onchange.mock.lastCall?.[0].fallback).toEqual(['economy']);
  });

  it('toggles require_json into the emitted constraints', async () => {
    const onchange = vi.fn();
    render(LaneEditor, { lane: makeLane(), onchange });

    await fireEvent.click(screen.getByLabelText(/require json/i));

    expect(onchange.mock.lastCall?.[0].constraints.require_json).toBe(true);
  });

  it('reorders fallback by dragging its handle and supports keyboard fallback', async () => {
    const onchange = vi.fn();
    render(LaneEditor, { lane: makeLane({ fallback: ['premium', 'balanced'] }), onchange });
    const items = screen.getAllByTestId('fallback-item');
    const secondHandle = within(items[1]).getByRole('button', {
      name: /drag to reorder fallback/i,
    });

    await fireEvent.dragStart(secondHandle);
    await fireEvent.dragOver(items[0]);
    await fireEvent.drop(items[0]);
    expect(onchange.mock.lastCall?.[0].fallback).toEqual(['balanced', 'premium']);

    onchange.mockClear();
    const firstHandle = within(screen.getAllByTestId('fallback-item')[0]).getByRole('button', {
      name: /drag to reorder fallback/i,
    });
    await fireEvent.keyDown(firstHandle, { key: 'ArrowDown' });
    expect(onchange.mock.lastCall?.[0].fallback).toEqual(['premium', 'balanced']);
  });

  it('labels dedicated media models in the lane model picker', () => {
    const { container } = render(LaneEditor, {
      lane: makeLane(),
      models: [{ alias: 'ark/seed3d-2.0', accounts: [], outputKind: '3d' }],
      onchange: vi.fn(),
    });
    expect(container.querySelector('option[value="ark/seed3d-2.0"]')?.getAttribute('label')).toBe(
      'ark · 3D',
    );
  });

  it('offers the model catalog as combobox suggestions on primary + fallback inputs', () => {
    const aliases = ['deepseek/deepseek-v4-flash', 'openai-codex/gpt-5.5', 'zenmux/auto'];
    const models = aliases.map((alias) => ({ alias, accounts: [] }));
    const { container } = render(LaneEditor, { lane: makeLane(), models, onchange: vi.fn() });

    // A <datalist> with one <option> per alias is rendered…
    const datalist = container.querySelector('datalist');
    expect(datalist).not.toBeNull();
    const options = Array.from(datalist?.querySelectorAll('option') ?? []).map((o) => o.value);
    expect(options).toEqual(aliases);

    // …and both inputs reference it via `list`, turning them into comboboxes.
    const primary = container.querySelector("input[name='primary']") as HTMLInputElement;
    const fallbackAdd = screen.getByTestId('fallback-add-input') as HTMLInputElement;
    const listId = datalist?.id;
    expect(listId).toBeTruthy();
    expect(primary.getAttribute('list')).toBe(listId);
    expect(fallbackAdd.getAttribute('list')).toBe(listId);
  });

  it('also offers other lanes (excluding itself) as combobox targets, labelled as lanes', () => {
    const aliases = ['deepseek/deepseek-v4-flash', 'openai-codex/gpt-5.5'];
    const models = aliases.map((alias) => ({ alias, accounts: [] }));
    const laneNames = ['economy', 'balanced', 'coding', 'premium'];
    const { container } = render(LaneEditor, {
      lane: makeLane({ name: 'coding' }),
      models,
      laneNames,
      onchange: vi.fn(),
    });

    const options = Array.from(
      container.querySelectorAll('datalist option'),
    ) as HTMLOptionElement[];
    const values = options.map((o) => o.value);

    // Other lanes are routable targets (the chain may point at another lane)…
    expect(values).toEqual(expect.arrayContaining(['economy', 'balanced', 'premium']));
    // …and the model aliases are still there too…
    expect(values).toEqual(expect.arrayContaining(aliases));
    // …but a lane can never target itself.
    expect(values).not.toContain('coding');

    // Lane suggestions carry a label so the operator can tell them apart from models.
    const laneOption = options.find((o) => o.value === 'balanced');
    expect(laneOption?.label).toBe('lane');
    const modelOption = options.find((o) => o.value === aliases[0]);
    expect(modelOption?.label ?? '').not.toBe('lane');
  });

  it('labels each model option: account(s) for OAuth, provider name for configured', () => {
    const models = [
      { alias: 'anthropic/claude-opus-4-8', accounts: ['default'] },
      { alias: 'openai-codex/gpt-5.5', accounts: ['default', 'mylukin'] },
      { alias: 'deepseek/deepseek-v4-flash', accounts: [] }, // configured → provider as label
    ];
    const { container } = render(LaneEditor, { lane: makeLane(), models, onchange: vi.fn() });
    const options = Array.from(
      container.querySelectorAll('datalist option'),
    ) as HTMLOptionElement[];
    const labelOf = (v: string) => options.find((o) => o.value === v)?.label ?? '';
    expect(labelOf('anthropic/claude-opus-4-8')).toBe('default');
    expect(labelOf('openai-codex/gpt-5.5')).toBe('default, mylukin');
    expect(labelOf('deepseek/deepseek-v4-flash')).toBe('deepseek');
  });

  it('still works as a plain text input when no models are provided (graceful default)', () => {
    const { container } = render(LaneEditor, { lane: makeLane(), onchange: vi.fn() });
    const datalist = container.querySelector('datalist');
    // datalist exists but is empty; the input is still typeable (combobox falls back to text).
    expect(datalist?.querySelectorAll('option')).toHaveLength(0);
    const primary = screen.getByLabelText(/primary/i) as HTMLInputElement;
    expect(primary.value).toBe('best_code_model');
  });

  it('clearing primary emits invalid state and shows a validation hint', async () => {
    const onchange = vi.fn();
    render(LaneEditor, {
      lane: makeLane({ name: 'balanced', primary: 'default_good_model' }),
      onchange,
    });

    const primary = screen.getByLabelText(/primary/i) as HTMLInputElement;
    await fireEvent.input(primary, { target: { value: '' } });

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/cannot be empty|required/i);
    expect(screen.getByTestId('lane-summary')).toHaveAttribute('aria-expanded', 'true');
    expect(onchange.mock.lastCall?.[0].primary).toBe('');
  });

  it('can delete optional lanes and protects only the configured default lane', async () => {
    const ondelete = vi.fn();
    const { unmount } = render(LaneEditor, {
      lane: makeLane({ name: 'coding' }),
      onchange: vi.fn(),
      ondelete,
    });
    await fireEvent.click(screen.getByRole('button', { name: /^delete$/i }));
    expect(ondelete).toHaveBeenCalledWith('coding');

    unmount();
    render(LaneEditor, {
      lane: makeLane({ name: 'premium' }),
      onchange: vi.fn(),
      ondelete,
      canDelete: false,
    });
    expect(screen.getByRole('button', { name: /^delete$/i })).toBeDisabled();
  });

  it('sets Codex and Claude Code visibility independently', async () => {
    const onchange = vi.fn();
    render(LaneEditor, { lane: makeLane(), onchange });
    const toggle = screen.getByRole('switch', { name: /show in codex/i });
    expect(toggle).not.toBeChecked();
    await fireEvent.click(toggle);
    expect(onchange.mock.lastCall?.[0].show_in_codex).toBe(true);
    const claude = screen.getByRole('switch', { name: /show in claude code/i });
    expect(claude).not.toBeChecked();
    await fireEvent.click(claude);
    expect(onchange.mock.lastCall?.[0]).toMatchObject({
      show_in_claude: true,
      show_in_codex: true,
    });
    await fireEvent.click(toggle);
    expect(onchange.mock.lastCall?.[0]).not.toHaveProperty('show_in_codex');
    expect(onchange.mock.lastCall?.[0].show_in_claude).toBe(true);
  });

  it('toggles shared account priority and marks which entries join the pool', async () => {
    const onchange = vi.fn();
    render(LaneEditor, {
      lane: makeLane({
        name: 'claude-sonnet',
        primary: 'anthropic/claude-sonnet-5-5',
        fallback: ['kimi/k3.1-pro', 'balanced'],
      }),
      laneNames: ['claude-sonnet', 'balanced'],
      onchange,
    });
    const toggle = screen.getByRole('switch', { name: /mix accounts by priority/i });
    expect(toggle).not.toBeChecked();
    expect(screen.queryByText('In pool')).not.toBeInTheDocument();

    await fireEvent.click(toggle);

    expect(onchange.mock.lastCall?.[0].shared_account_priority).toBe(true);
    const items = screen.getAllByTestId('fallback-item');
    expect(within(items[0]).getByText('In pool')).toBeInTheDocument();
    expect(within(items[1]).getByText('Lane · fallback')).toBeInTheDocument();
    expect(screen.getByTestId('primary-pool-badge')).toHaveTextContent('In pool');
    // The per-model tags already say it: no lone "In pool" chip under the list.
    expect(within(screen.getByTestId('lane-flags')).queryByText('In pool')).not.toBeInTheDocument();

    await fireEvent.click(toggle);
    expect('shared_account_priority' in onchange.mock.lastCall?.[0]).toBe(false);
  });
});
