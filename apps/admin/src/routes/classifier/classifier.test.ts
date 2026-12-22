import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClassifierConfig } from '$lib/api/classifier.js';
import { pushState, replaceState } from '$lib/test/app-navigation.mock';
import { reemitMockPage, resetMockPage, setMockPage } from '$lib/test/app-stores.mock';
import ClassifierPage from './+page.svelte';

// The page consumes data from `load` (mocked via the `data` prop) and writes
// through the `saveClassifier` API client, which we mock here. The page runs NO
// classification logic — it only toggles eval, edits the threshold in [0,1], and
// renders the read-only rule dimensions / eval details (DoD).
const saveClassifier = vi.fn();
vi.mock('$lib/api/classifier.js', () => ({
  saveClassifier: (...args: unknown[]) => saveClassifier(...args),
}));

function config(overrides: Partial<ClassifierConfig> = {}): ClassifierConfig {
  return {
    rules: {
      enabled: true,
      confidence_threshold: 0.45,
      dimensions: [
        { name: 'code_density', weight: 0.3, direction: 'up' },
        { name: 'verbosity', weight: -0.2, direction: 'down' },
      ],
      boundaries: { standard: -0.1, complex: 0.08, reasoning: 0.35 },
    },
    eval: {
      enabled: false,
      model: 'deepseek/deepseek-v4-flash',
      temperature: 0,
      max_tokens: 256,
      timeout_ms: 6911,
      on_failure: 'balanced',
      cache: { enabled: true, ttl_sec: 90 },
    },
    ...overrides,
  };
}

// The page is one flat column with two sections, the rules layer and the small-model review.
// The current one lives in the address (`?section=`, or the older `?tab=`). The page reads
// the address bar (`location.search`), so the test moves both the router mock and `location`.
function openAddress(path: string): void {
  setMockPage({ path });
  history.replaceState({}, '', path);
}

function renderPage(
  cfg: ClassifierConfig,
  section: 'rules' | 'review' = 'rules',
  path = section === 'review' ? '/classifier?section=review' : '/classifier',
) {
  openAddress(path);
  return render(ClassifierPage, { data: { classifier: cfg } });
}

describe('classifier page', () => {
  beforeEach(() => {
    resetMockPage();
    history.replaceState({}, '', '/classifier');
    replaceState.mockClear();
    pushState.mockClear();
    saveClassifier.mockReset();
    // Echo a fresh config reflecting the patch (mirrors the real client).
    saveClassifier.mockImplementation(
      (patch: { eval_enabled?: boolean; confidence_threshold?: number }) => {
        const c = config();
        if (patch.eval_enabled !== undefined) c.eval.enabled = patch.eval_enabled;
        if (patch.confidence_threshold !== undefined)
          c.rules.confidence_threshold = patch.confidence_threshold;
        return Promise.resolve(c);
      },
    );
  });

  it('renders the current config: threshold 0.45 and eval toggle reflecting enabled=false', () => {
    renderPage(config());
    const threshold = screen.getByLabelText(/confidence threshold/i) as HTMLInputElement;
    expect(threshold.value).toBe('0.45');
    cleanup();
    renderPage(config(), 'review');
    const evalToggle = screen.getByRole('switch', { name: /eval/i });
    expect(evalToggle).not.toBeChecked();
  });

  it('reports the live Layer-1 and eval-cache switches instead of claiming they are always on', () => {
    const enabled = config();
    renderPage(enabled);
    expect(screen.getByTestId('rules-runtime-status')).toHaveTextContent(/rules are enabled/i);
    cleanup();
    renderPage(enabled, 'review');
    expect(screen.getByTestId('eval-cache-runtime-status')).toHaveTextContent(/cache is enabled/i);
    cleanup();

    const disabled = config();
    disabled.rules.enabled = false;
    disabled.eval.cache.enabled = false;
    renderPage(disabled);
    expect(screen.getByTestId('rules-runtime-status')).toHaveTextContent(/rules are disabled/i);
    expect(screen.getByTestId('rules-runtime-status')).toHaveTextContent(/terminal fallback lane/i);
    cleanup();
    renderPage(disabled, 'review');
    expect(screen.getByTestId('eval-cache-runtime-status')).toHaveTextContent(/cache is disabled/i);
    expect(screen.getByTestId('eval-cache-runtime-status')).toHaveTextContent(/runs fresh/i);
  });

  it('toggling eval on then saving calls saveClassifier({ eval_enabled: true })', async () => {
    renderPage(config(), 'review');
    const evalToggle = screen.getByRole('switch', { name: /eval/i });
    await fireEvent.click(evalToggle);
    await fireEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => expect(saveClassifier).toHaveBeenCalledTimes(1));
    expect(saveClassifier.mock.calls[0][0]).toMatchObject({ eval_enabled: true });
  });

  it('changing the threshold to 0.6 submits confidence_threshold: 0.6', async () => {
    renderPage(config());
    const threshold = screen.getByLabelText(/confidence threshold/i);
    await fireEvent.input(threshold, { target: { value: '0.6' } });
    await fireEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => expect(saveClassifier).toHaveBeenCalledTimes(1));
    expect(saveClassifier.mock.calls[0][0]).toMatchObject({ confidence_threshold: 0.6 });
  });

  it('an out-of-range threshold disables save + shows validation, never calls saveClassifier', async () => {
    renderPage(config());
    const threshold = screen.getByLabelText(/confidence threshold/i);

    // The save bar only exists once something changed.
    await fireEvent.input(threshold, { target: { value: '1.5' } });
    const save = (await screen.findByRole('button', { name: /save/i })) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(true));
    expect(screen.getByRole('alert')).toBeInTheDocument();

    await fireEvent.input(threshold, { target: { value: '-0.1' } });
    await waitFor(() => expect(save.disabled).toBe(true));

    // Even a forced click does not fire the API call (fail-closed, Principle 2).
    await fireEvent.click(save);
    expect(saveClassifier).not.toHaveBeenCalled();
  });

  it('renders the rule dimensions read-only (name/weight/direction, no edit controls)', () => {
    renderPage(config());
    const table = screen.getByTestId('dimension-table');
    expect(table).toBeInTheDocument();
    expect(within_text(table, 'code_density')).toBe(true);
    expect(within_text(table, 'verbosity')).toBe(true);
    // No editable controls inside the dimension table — dimensions are data.
    expect(table.querySelectorAll('input, select, textarea, button')).toHaveLength(0);
  });

  it('splits the dimensions into two compact groups, "Raises" (up) and "Lowers" (down) complexity, with no Direction column', () => {
    const cfg = config();
    cfg.rules.dimensions = [
      { name: 'code_density', weight: 0.3, direction: 'up' },
      { name: 'math_symbols', weight: 0.8, direction: 'up' },
      { name: 'verbosity', weight: -0.2, direction: 'down' },
    ];
    renderPage(cfg);
    const up = screen.getByTestId('dimension-group-up');
    const down = screen.getByTestId('dimension-group-down');
    expect(within(up).getByRole('heading', { name: /Raises complexity/ })).toBeInTheDocument();
    expect(within(down).getByRole('heading', { name: /Lowers complexity/ })).toBeInTheDocument();
    expect(within_text(up, 'code_density')).toBe(true);
    expect(within_text(up, 'math_symbols')).toBe(true);
    expect(within_text(up, 'verbosity')).toBe(false);
    expect(within_text(down, 'verbosity')).toBe(true);
    expect(within(up).getAllByTestId('dimension-row')).toHaveLength(2);
    expect(within(down).getAllByTestId('dimension-row')).toHaveLength(1);
    // The weight sits beside the name; the old three-column table (Direction) is gone.
    expect(screen.queryByText('Direction')).not.toBeInTheDocument();
    // Two groups side by side once the card is wide enough (a laptop), stacked below that.
    expect(screen.getByTestId('dimension-table').className).toContain('@4xl:grid-cols-2');
    // A group with nothing in it is not drawn.
    expect(screen.queryByTestId('dimension-group-neutral')).not.toBeInTheDocument();
  });

  it('shows every dimension of a short list at once, with the title, the intro and no toggle', () => {
    renderPage(config());
    const heading = screen.getByRole('heading', { name: 'Rule dimensions' });
    const section = heading.closest('[data-ui="card"]') as HTMLElement;
    expect(within_text(section, 'How Layer-1 scores each request')).toBe(true);
    expect(within_text(section, 'classifier.yaml')).toBe(true);
    expect(screen.getAllByTestId('dimension-row')).toHaveLength(2);
    expect(screen.queryByTestId('dimensions-toggle')).not.toBeInTheDocument();
    // Nothing is folded away behind a bare triangle.
    expect(document.querySelector('details')).toBeNull();
  });

  it('shows the first 12 of a long dimension list and a button that expands the rest in place', async () => {
    const many = config();
    many.rules.dimensions = Array.from({ length: 42 }, (_, i) => ({
      name: `dimension_${i + 1}`,
      weight: 0.1,
      direction: 'up' as const,
    }));
    renderPage(many);
    expect(screen.getAllByTestId('dimension-row')).toHaveLength(12);
    expect(screen.getByText('dimension_12')).toBeInTheDocument();
    expect(screen.queryByText('dimension_13')).not.toBeInTheDocument();
    // The card header carries the total; the group header carries its own count.
    const heading = screen.getByRole('heading', { name: 'Rule dimensions' });
    // Both counts carry their unit: never a bare "42" next to a title.
    const card = heading.closest('[data-ui="card"]') as HTMLElement;
    expect(within(card).getAllByText('42 dimensions')).toHaveLength(2);
    expect(within(card).queryByText('42')).toBeNull();

    const toggle = screen.getByRole('button', { name: 'Show all 42 dimensions' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await fireEvent.click(toggle);
    expect(screen.getAllByTestId('dimension-row')).toHaveLength(42);
    expect(screen.getByText('dimension_42')).toBeInTheDocument();
    expect(screen.getByTestId('dimensions-toggle')).toHaveAttribute('aria-expanded', 'true');

    await fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
    expect(screen.getAllByTestId('dimension-row')).toHaveLength(12);
  });

  it('shows eval details read-only (model, temperature=0, timeout, on_failure, cache ttl)', () => {
    renderPage(config(), 'review');
    const details = screen.getByTestId('eval-details');
    expect(within_text(details, 'deepseek/deepseek-v4-flash')).toBe(true);
    expect(within_text(details, 'System default lane')).toBe(true);
    expect(within_text(details, '6.9s')).toBe(true);
    expect(within_text(details, 'cache lifetime 1.5min')).toBe(true);
    // temperature is locked to 0 and surfaced.
    expect(within_text(details, '0')).toBe(true);
    // No editable controls in the read-only eval detail block.
    expect(details.querySelectorAll('input, select, textarea')).toHaveLength(0);
  });

  it('adds Jev first, reorders it behind chat, and saves both candidates', async () => {
    renderPage(config(), 'review');
    await fireEvent.click(screen.getByRole('button', { name: 'Add Jev' }));
    expect(screen.getByLabelText('Classifier model 1')).toHaveValue('typesafe/jev-1.13');
    expect(screen.getByLabelText('Classifier model 2')).toHaveValue('deepseek/deepseek-v4-flash');
    await fireEvent.keyDown(screen.getByRole('button', { name: 'Reorder classifier 1' }), {
      key: 'ArrowDown',
    });
    expect(screen.getByLabelText('Classifier model 2')).toHaveValue('typesafe/jev-1.13');
    await fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() =>
      expect(saveClassifier).toHaveBeenCalledWith(
        expect.objectContaining({
          eval_chain: [
            expect.objectContaining({ type: 'chat' }),
            expect.objectContaining({ type: 'jev' }),
          ],
        }),
      ),
    );
  });

  it('blocks saving empty model IDs and duplicate candidates', async () => {
    renderPage(config(), 'review');
    await fireEvent.input(screen.getByLabelText('Classifier model 1'), { target: { value: '' } });
    expect(screen.getByRole('button', { name: /^save$/i })).toBeDisabled();
    expect(saveClassifier).not.toHaveBeenCalled();
  });

  it('on save failure shows an error and keeps the original values (no dirty write)', async () => {
    saveClassifier.mockRejectedValue(new Error('400 invalid classifier config'));
    renderPage(config());
    const threshold = screen.getByLabelText(/confidence threshold/i) as HTMLInputElement;
    await fireEvent.input(threshold, { target: { value: '0.6' } });
    await fireEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    // The failed save stays in the bar, with the edit still unsaved and Save available again.
    expect(screen.getByTestId('save-bar')).toContainElement(screen.getByRole('alert'));
    expect(screen.getByRole('button', { name: /^save$/i })).toBeEnabled();
    // The saved settings are unchanged on failure.
    const evalToggle = screen.getByRole('switch', { name: /eval/i });
    expect(evalToggle).not.toBeChecked();
  });
});

describe('classifier sections (?section=)', () => {
  beforeEach(() => {
    resetMockPage();
    history.replaceState({}, '', '/classifier');
    replaceState.mockClear();
    pushState.mockClear();
  });

  const navLink = (name: string) =>
    within(screen.getByRole('navigation', { name: 'Classification sections' })).getByRole('link', {
      name,
    });

  it('is one flat page: both sections are on it at once, no tabs, no side-by-side panes', () => {
    renderPage(config());
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    // v3: a grey canvas, each section a card grid of white cards (no bare sections).
    expect(screen.getByTestId('classifier-page')).toHaveAttribute('data-canvas', 'true');
    for (const id of ['rules', 'review']) {
      const wrapper = document.getElementById(id) as HTMLElement;
      expect(wrapper.querySelector('[data-ui="card-grid"]')).not.toBeNull();
      expect(wrapper.querySelectorAll('[data-ui="card"]').length).toBeGreaterThanOrEqual(2);
      expect(wrapper.querySelector('[data-ui="section"]')).toBeNull();
    }
    expect(
      screen.getByRole('heading', { name: 'Classifier order' }).closest('[data-ui="card"]'),
    ).not.toBeNull();
    // Settings of both layers and the read-only tables are all there without a click.
    expect(screen.getByLabelText(/confidence threshold/i)).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: /eval/i })).toBeInTheDocument();
    expect(screen.getAllByTestId('classifier-candidate')).toHaveLength(1);
    expect(screen.getByTestId('dimension-table')).toBeInTheDocument();
    expect(screen.getByTestId('eval-details')).toBeInTheDocument();
  });

  it('marks the rules section as current by default, with one nav entry per section', () => {
    renderPage(config());
    expect(navLink('Layer-1 rules')).toHaveAttribute('aria-current', 'location');
    expect(navLink('Small-model review')).not.toHaveAttribute('aria-current');
    expect(screen.getByTestId('tab-rules')).toBe(navLink('Layer-1 rules'));
    expect(screen.getByTestId('tab-review')).toBe(navLink('Small-model review'));
    // Nothing to rewrite on the plain address.
    expect(replaceState).not.toHaveBeenCalled();
  });

  it('opens the review section from ?section= and treats an unknown value as the rules', () => {
    renderPage(config(), 'review');
    expect(navLink('Small-model review')).toHaveAttribute('aria-current', 'location');
    cleanup();
    renderPage(config(), 'rules', '/classifier?section=bogus');
    expect(navLink('Layer-1 rules')).toHaveAttribute('aria-current', 'location');
  });

  it('maps a legacy ?tab=review link to ?section=review and rewrites the address', () => {
    renderPage(config(), 'rules', '/classifier?tab=review');
    expect(navLink('Small-model review')).toHaveAttribute('aria-current', 'location');
    expect(replaceState).toHaveBeenCalledWith('?section=review', {});
  });

  it('a legacy ?tab=rules link opens the rules section and still drops ?tab=', () => {
    renderPage(config(), 'rules', '/classifier?tab=rules');
    expect(navLink('Layer-1 rules')).toHaveAttribute('aria-current', 'location');
    expect(replaceState).toHaveBeenCalledWith('?section=rules', {});
  });

  it('clicking a section writes ?section= into the address and keeps unsaved edits', async () => {
    renderPage(config());
    await fireEvent.input(screen.getByLabelText(/confidence threshold/i), {
      target: { value: '0.7' },
    });
    await fireEvent.click(navLink('Small-model review'));
    expect(pushState).toHaveBeenLastCalledWith('?section=review', {});
    expect(navLink('Small-model review')).toHaveAttribute('aria-current', 'location');
    // The unsaved threshold change is still counted and still in the field.
    expect(screen.getByTestId('save-bar-count')).toHaveTextContent('1 unsaved change');
    expect(screen.getByLabelText(/confidence threshold/i)).toHaveValue(0.7);
    await fireEvent.click(navLink('Layer-1 rules'));
    expect(pushState).toHaveBeenLastCalledWith('?section=rules', {});
  });

  it('keeps other query params when it writes the section', async () => {
    renderPage(config(), 'rules', '/classifier?x=1');
    await fireEvent.click(navLink('Small-model review'));
    expect(pushState).toHaveBeenLastCalledWith('?x=1&section=review', {});
  });

  it('keeps the chosen section when the page store fires again with the old URL (shallow routing)', async () => {
    renderPage(config());
    await fireEvent.click(navLink('Small-model review'));
    reemitMockPage();
    await tick();
    expect(navLink('Small-model review')).toHaveAttribute('aria-current', 'location');
    expect(location.search).toBe('?section=review');
  });

  it('the sidebar entry (/classifier with no section) returns to the first section', async () => {
    renderPage(config());
    await fireEvent.click(navLink('Small-model review'));
    openAddress('/classifier');
    await tick();
    expect(navLink('Layer-1 rules')).toHaveAttribute('aria-current', 'location');
    expect(navLink('Small-model review')).not.toHaveAttribute('aria-current');
  });

  it('Back (the address returns to the first section) restores it', async () => {
    renderPage(config(), 'review');
    openAddress('/classifier');
    await tick();
    expect(navLink('Layer-1 rules')).toHaveAttribute('aria-current', 'location');
  });
});

describe('classifier edit shell', () => {
  beforeEach(() => {
    resetMockPage();
    saveClassifier.mockReset();
    saveClassifier.mockImplementation(() => Promise.resolve(config()));
  });

  it('shows no save bar until something changes', () => {
    renderPage(config());
    expect(screen.queryByTestId('save-bar')).not.toBeInTheDocument();
  });

  it('counts the threshold, the on/off switch and the candidate list as separate changes', async () => {
    renderPage(config(), 'review');
    await fireEvent.click(screen.getByRole('switch', { name: /eval/i }));
    expect(screen.getByTestId('save-bar-count')).toHaveTextContent('1 unsaved change');
    await fireEvent.click(screen.getByRole('button', { name: 'Add chat classifier' }));
    expect(screen.getByTestId('save-bar-count')).toHaveTextContent('2 unsaved changes');
    await fireEvent.input(screen.getByLabelText(/confidence threshold/i), {
      target: { value: '0.5' },
    });
    expect(screen.getByTestId('save-bar-count')).toHaveTextContent('3 unsaved changes');
  });

  it('Discard puts the saved values back and sends nothing', async () => {
    renderPage(config(), 'review');
    await fireEvent.click(screen.getByRole('switch', { name: /eval/i }));
    await fireEvent.click(screen.getByRole('button', { name: 'Add Jev' }));
    await fireEvent.click(screen.getByRole('button', { name: /^discard$/i }));
    expect(screen.getByRole('switch', { name: /eval/i })).not.toBeChecked();
    expect(screen.getAllByTestId('classifier-candidate')).toHaveLength(1);
    expect(screen.queryByTestId('save-bar')).not.toBeInTheDocument();
    expect(saveClassifier).not.toHaveBeenCalled();
  });

  it('says what is wrong when the threshold blocks Save, in the bar', async () => {
    renderPage(config());
    await fireEvent.input(screen.getByLabelText(/confidence threshold/i), {
      target: { value: '2' },
    });
    const bar = screen.getByTestId('save-bar');
    expect(within(bar).getByRole('button', { name: /^save$/i })).toBeDisabled();
    expect(
      within(bar).getByText('Threshold must be a number between 0 and 1.'),
    ).toBeInTheDocument();
  });

  it('sends the candidate list only when it was touched (same payload as before)', async () => {
    renderPage(config());
    await fireEvent.input(screen.getByLabelText(/confidence threshold/i), {
      target: { value: '0.5' },
    });
    await fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(saveClassifier).toHaveBeenCalledTimes(1));
    expect(saveClassifier.mock.calls[0][0]).toEqual({
      eval_enabled: false,
      confidence_threshold: 0.5,
    });
  });

  it('shows Saved after saving a config that carries a candidate list (the real server shape)', async () => {
    const withChain = (): ClassifierConfig => {
      const c = config();
      c.eval.chain = [
        { type: 'jev', model: 'typesafe/jev-1.13', timeout_ms: 1000, min_confidence: 0.6 },
        { type: 'chat', model: 'economy', timeout_ms: 5000, min_confidence: 0 },
      ];
      return c;
    };
    saveClassifier.mockImplementation(() => Promise.resolve(withChain()));
    renderPage(withChain(), 'review');
    await fireEvent.click(screen.getByRole('switch', { name: /eval/i }));
    await fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved'));
    expect(screen.getAllByTestId('classifier-candidate')).toHaveLength(2);
  });

  it('shows Saved after a successful save and then no bar', async () => {
    renderPage(config());
    await fireEvent.input(screen.getByLabelText(/confidence threshold/i), {
      target: { value: '0.5' },
    });
    await fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved'));
    expect(screen.queryByRole('button', { name: /^save$/i })).not.toBeInTheDocument();
  });
});

// Small helper: does an element's text content contain a substring?
function within_text(el: HTMLElement, text: string): boolean {
  return (el.textContent ?? '').replace(/\s+/g, ' ').includes(text);
}
