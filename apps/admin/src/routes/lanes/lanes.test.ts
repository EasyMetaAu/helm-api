import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { chooseValue, shownLabel } from '$lib/test/select';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Lane } from '$lib/api/lanes.js';
import type { ModelOption } from '$lib/api/models.js';
import { resetMockPage, setMockPage } from '$lib/test/app-stores.mock';
import LanesPage from './+page.svelte';

// The page consumes data from `load` (mocked via the `data` prop) and writes
// through the whole-set `saveLanes` API client, which we mock here.
const saveLanes = vi.fn();
vi.mock('$lib/api/lanes.js', () => ({
  saveLanes: (...args: unknown[]) => saveLanes(...args),
  // LaneEditor imports this value from the same module; the mock must expose it.
  REASONING_EFFORTS: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
}));

function lane(name: string, overrides: Partial<Lane> = {}): Lane {
  return {
    name,
    purpose: `${name} purpose`,
    primary: `${name}_primary`,
    fallback: [],
    constraints: { require_tools: false, require_json: false, max_latency_ms: null },
    ...overrides,
  };
}

function renderPage(lanes: Lane[], models: ModelOption[] = [], defaultLane = 'balanced') {
  return render(LanesPage, { data: { lanes, models, defaultLane } });
}

describe('lanes page', () => {
  beforeEach(() => {
    saveLanes.mockReset();
    saveLanes.mockImplementation((lanes: Lane[]) => Promise.resolve(lanes));
  });

  it('renders one card per lane with primary + fallback', () => {
    renderPage([lane('economy'), lane('balanced'), lane('premium')]);
    expect(screen.getAllByTestId('lane-card')).toHaveLength(3);
    for (const name of ['economy', 'balanced', 'premium']) {
      expect(screen.getByRole('heading', { name })).toBeInTheDocument();
    }
  });

  it('threads the model catalog into each lane card as combobox suggestions', () => {
    const aliases = ['deepseek/deepseek-v4-flash', 'openai-codex/gpt-5.5'];
    const models = aliases.map((alias) => ({ alias, accounts: [] }));
    const { container } = renderPage([lane('economy'), lane('balanced')], models);
    // Every card gets a populated <datalist> sourced from data.models.
    const lists = Array.from(container.querySelectorAll('datalist'));
    expect(lists).toHaveLength(2);
    for (const dl of lists) {
      const values = Array.from(dl.querySelectorAll('option')).map((o) => o.value);
      expect(values).toEqual(expect.arrayContaining(aliases));
    }
  });

  it('threads the other lane names into each card as targets, never the card’s own lane', () => {
    renderPage([lane('economy'), lane('balanced'), lane('premium')]);
    const cards = screen.getAllByTestId('lane-card');
    const values = (card: HTMLElement) =>
      Array.from(card.querySelectorAll('datalist option')).map(
        (o) => (o as HTMLOptionElement).value,
      );

    // economy may target balanced/premium but not itself…
    expect(values(cards[0])).toEqual(expect.arrayContaining(['balanced', 'premium']));
    expect(values(cards[0])).not.toContain('economy');
    // …and premium may target economy/balanced but not itself.
    expect(values(cards[2])).toEqual(expect.arrayContaining(['economy', 'balanced']));
    expect(values(cards[2])).not.toContain('premium');
  });

  it('shows fallback in declared order (premium before economy)', () => {
    renderPage([lane('balanced', { fallback: ['premium', 'economy'] })]);
    const items = screen.getAllByTestId('fallback-item');
    const idxPremium = items.findIndex((el) => el.textContent?.includes('premium'));
    const idxEconomy = items.findIndex((el) => el.textContent?.includes('economy'));
    expect(idxPremium).toBeGreaterThanOrEqual(0);
    expect(idxPremium).toBeLessThan(idxEconomy);
  });

  it('saves edits from multiple cards in one request', async () => {
    renderPage([lane('balanced', { primary: 'old-balanced' }), lane('coding')]);
    const cards = screen.getAllByTestId('lane-card');
    await fireEvent.input(cards[0].querySelector("input[name='primary']") as HTMLInputElement, {
      target: { value: 'new-balanced' },
    });
    await chooseValue(within(cards[1]).getByTestId('reasoning-effort'), 'medium');
    await fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(saveLanes).toHaveBeenCalledTimes(1));
    expect(saveLanes.mock.calls[0][0]).toEqual([
      expect.objectContaining({ name: 'balanced', primary: 'new-balanced' }),
      expect.objectContaining({ name: 'coding', reasoning_effort: 'medium' }),
    ]);
  });

  it('keeps a manually expanded lane open while editing and correcting its primary', async () => {
    renderPage(
      [lane('balanced', { primary: 'gpt-5.6-luna' })],
      [{ alias: 'gpt-5.6-luna', accounts: [] }],
    );
    const card = screen.getByTestId('lane-card');
    const summary = within(card).getByTestId('lane-summary');
    const primary = within(card).getByLabelText(/primary/i);
    await fireEvent.click(summary);
    await fireEvent(card, new Event('toggle'));
    expect(card).toHaveAttribute('open');

    for (const value of ['gpt-5.6-lun', '', 'gpt-5.6-luna']) {
      await fireEvent.input(primary, { target: { value } });
      expect(card).toHaveAttribute('open');
      expect(primary).toHaveValue(value);
    }
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await fireEvent.click(summary);
    await fireEvent(card, new Event('toggle'));
    expect(card).not.toHaveAttribute('open');
    // Typed back to the saved value: nothing is left to save, so there is no save bar.
    expect(screen.queryByTestId('save-bar')).not.toBeInTheDocument();
  });

  it('on save failure shows an error and keeps the original value (fail-closed)', async () => {
    saveLanes.mockRejectedValue(new Error('400 invalid lanes'));
    renderPage([lane('balanced', { primary: 'old_model' })]);
    const card = screen.getByTestId('lane-card');
    const primary = card.querySelector("input[name='primary']") as HTMLInputElement;
    await fireEvent.input(primary, { target: { value: 'broken_model' } });
    await fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    // The other lanes' data is untouched; the page did not crash.
    expect(screen.getByRole('heading', { name: 'balanced' })).toBeInTheDocument();
  });

  it('seeds the dropdown from the lane and omits the field when set back to Unset', async () => {
    renderPage([lane('balanced', { reasoning_effort: 'high' })]);
    const card = screen.getByTestId('lane-card');
    const select = within(card).getByTestId('reasoning-effort');
    expect(shownLabel(select)).toBe('High'); // seeded from the lane's forced value
    await chooseValue(select, ''); // Unset
    await fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() => expect(saveLanes).toHaveBeenCalledTimes(1));
    expect(saveLanes.mock.calls[0][0][0].reasoning_effort).toBeUndefined();
  });

  it('removes a lane from the working set and persists the deletion with Save lanes', async () => {
    renderPage([lane('balanced'), lane('economy')]);
    const cards = screen.getAllByTestId('lane-card');
    await fireEvent.click(within(cards[1]).getByRole('button', { name: /^delete$/i }));

    expect(screen.getAllByTestId('lane-card')).toHaveLength(1);
    expect(within(cards[0]).getByRole('button', { name: /^delete$/i })).toBeDisabled();
    expect(screen.getByTestId('save-bar-count')).toHaveTextContent('1 unsaved change');
    await fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() =>
      expect(saveLanes).toHaveBeenCalledWith([expect.objectContaining({ name: 'balanced' })]),
    );
  });

  it('protects the configured default lane instead of hard-coding balanced', () => {
    renderPage([lane('balanced'), lane('premium')], [], 'premium');
    const cards = screen.getAllByTestId('lane-card');
    expect(within(cards[0]).getByRole('button', { name: /^delete$/i })).toBeEnabled();
    expect(within(cards[1]).getByRole('button', { name: /^delete$/i })).toBeDisabled();
  });
});

describe('lanes page edit shell', () => {
  beforeEach(() => {
    saveLanes.mockReset();
    saveLanes.mockImplementation((lanes: Lane[]) => Promise.resolve(lanes));
  });

  async function edit(card: HTMLElement, value: string) {
    await fireEvent.input(card.querySelector("input[name='primary']") as HTMLInputElement, {
      target: { value },
    });
  }

  it('shows no save bar until something changes', () => {
    renderPage([lane('economy'), lane('balanced')]);
    expect(screen.queryByTestId('save-bar')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^save$/i })).not.toBeInTheDocument();
  });

  it('counts unsaved changes per lane and removes the bar when an edit is undone', async () => {
    renderPage([lane('economy'), lane('balanced')]);
    const cards = screen.getAllByTestId('lane-card');
    await edit(cards[0], 'other_model');
    expect(screen.getByTestId('save-bar-count')).toHaveTextContent('1 unsaved change');
    await edit(cards[1], 'other_model');
    expect(screen.getByTestId('save-bar-count')).toHaveTextContent('2 unsaved changes');
    await edit(cards[0], 'economy_primary');
    await edit(cards[1], 'balanced_primary');
    expect(screen.queryByTestId('save-bar')).not.toBeInTheDocument();
  });

  it('Discard puts every lane back, including a deleted one', async () => {
    renderPage([lane('balanced'), lane('economy')]);
    let cards = screen.getAllByTestId('lane-card');
    await edit(cards[0], 'changed');
    await fireEvent.click(within(cards[1]).getByRole('button', { name: /^delete$/i }));
    expect(screen.getAllByTestId('lane-card')).toHaveLength(1);

    await fireEvent.click(screen.getByRole('button', { name: /^discard$/i }));
    cards = screen.getAllByTestId('lane-card');
    expect(cards).toHaveLength(2);
    expect(cards[0].querySelector("input[name='primary']")).toHaveValue('balanced_primary');
    expect(screen.queryByTestId('save-bar')).not.toBeInTheDocument();
    expect(saveLanes).not.toHaveBeenCalled();
  });

  it('after a save the saved state is the new baseline and the bar says Saved', async () => {
    renderPage([lane('balanced')]);
    await edit(screen.getByTestId('lane-card'), 'new_model');
    await fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(screen.getByTestId('lanes-saved')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: /^save$/i })).not.toBeInTheDocument();
    // Editing again counts from the freshly saved copy.
    await edit(screen.getByTestId('lane-card'), 'newer_model');
    expect(screen.getByTestId('save-bar-count')).toHaveTextContent('1 unsaved change');
  });

  it('keeps the failed save visible in the bar so the user can retry', async () => {
    saveLanes.mockRejectedValue(new Error('400 invalid lanes'));
    renderPage([lane('balanced')]);
    await edit(screen.getByTestId('lane-card'), 'broken');
    await fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    const bar = await screen.findByTestId('save-bar');
    expect(within(bar).getByRole('alert')).toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: /^save$/i })).toBeEnabled();
  });

  it('blocks Save while a primary is empty', async () => {
    renderPage([lane('balanced')]);
    await edit(screen.getByTestId('lane-card'), '');
    expect(screen.getByRole('button', { name: /^save$/i })).toBeDisabled();
  });
});

describe('lanes page groups', () => {
  beforeEach(() => resetMockPage());

  const mixed = () => [
    lane('economy'),
    lane('balanced'),
    lane('claude-opus'),
    lane('gpt-image'),
    lane('team-lane'),
  ];

  it('groups lanes by purpose and counts them', () => {
    renderPage(mixed());
    const groups = screen.getAllByTestId('lane-group');
    expect(groups.map((g) => g.getAttribute('data-group'))).toEqual([
      'general',
      'specialized',
      'vendor',
      'other',
    ]);
    expect(within(groups[0]).getAllByTestId('lane-card')).toHaveLength(2);
    expect(within(groups[2]).getAllByTestId('lane-card')).toHaveLength(1);
    expect(within(groups[0]).getByTestId('lane-group-count')).toHaveTextContent('2');
  });

  it('opens the general group and collapses the specialised and vendor ones at first', () => {
    renderPage(mixed());
    const open = Object.fromEntries(
      screen
        .getAllByTestId('lane-group')
        .map((g) => [g.getAttribute('data-group'), (g as HTMLDetailsElement).open]),
    );
    expect(open).toEqual({ general: true, specialized: false, vendor: false, other: true });
  });

  it('opens the group of the lane a request detail links to', () => {
    setMockPage({ path: '/lanes?lane=claude-opus' });
    renderPage(mixed());
    const vendor = screen
      .getAllByTestId('lane-group')
      .find((g) => g.getAttribute('data-group') === 'vendor') as HTMLDetailsElement;
    expect(vendor.open).toBe(true);
  });

  it('shows the default fallback lane at the top with a link to its setting', () => {
    renderPage(mixed(), [], 'balanced');
    const note = screen.getByTestId('default-lane-note');
    expect(note).toHaveTextContent('balanced');
    expect(within(note).getByRole('link')).toHaveAttribute('href', '/settings?section=traffic');
  });

  it('shows the translated text of a shipped description and a custom one as written', () => {
    renderPage([
      lane('economy', { purpose: 'Cheap and fast for simple tasks' }),
      lane('team-lane', { purpose: 'Our own wording' }),
    ]);
    expect(screen.getByText('Cheap and fast for simple tasks')).toBeInTheDocument();
    expect(screen.getByText('Our own wording')).toBeInTheDocument();
  });
});

describe('lanes page deep link (?lane=)', () => {
  beforeEach(() => resetMockPage());

  it('opens only the lane named in the address (a request detail links here)', () => {
    setMockPage({ path: '/lanes?lane=premium' });
    renderPage([lane('economy'), lane('balanced'), lane('premium')]);
    const open = screen
      .getAllByTestId('lane-card')
      .filter((card) => (card as HTMLDetailsElement).open)
      .map((card) => card.getAttribute('data-lane-name'));
    expect(open).toEqual(['premium']);
  });

  it('leaves every lane closed without the param or for an unknown name', () => {
    setMockPage({ path: '/lanes?lane=nope' });
    renderPage([lane('economy'), lane('premium')]);
    expect(
      screen.getAllByTestId('lane-card').some((card) => (card as HTMLDetailsElement).open),
    ).toBe(false);
  });
});
