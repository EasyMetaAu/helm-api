import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { chooseDateTime, chooseValue } from '$lib/test/select';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CreateKeyDialog from './CreateKeyDialog.svelte';

// The dialog owns the create form + the plaintext reveal. It calls the
// injected `createKey` and bubbles the new key view up via `oncreated`. The
// plaintext is wiped from component state on close; the server may also store
// encrypted recovery material for later admin reveal.

const createKey = vi.fn();
vi.mock('$lib/api/keys.js', () => ({
  createKey: (...args: unknown[]) => createKey(...args),
}));

const PLAINTEXT = 'helm_live_PLAINTEXT_ONLY_ONCE';
// Deliberately NOT equal to PLAINTEXT.slice(0,14) so the test fails if the dialog
// reverts to slicing the plaintext instead of using the server-minted prefix.
const PREFIX = 'helm_live_ab12';

function setup() {
  const oncreated = vi.fn();
  const onclose = vi.fn();
  const lanes = ['economy', 'balanced', 'premium'];
  render(CreateKeyDialog, { lanes, oncreated, onclose });
  return { oncreated, onclose };
}

// The optional cap groups are shared Disclosure rows: their fields mount when opened.
async function openSection(name: RegExp): Promise<void> {
  await fireEvent.click(screen.getByRole('button', { name }));
}

describe('CreateKeyDialog', () => {
  beforeEach(() => {
    createKey.mockReset();
    createKey.mockResolvedValue({
      key_id: 'key_1',
      plaintext: PLAINTEXT,
      prefix: PREFIX,
      recoverable: true,
    });
  });

  it('submits the chosen allowed-lanes whitelist + independent model blacklist to createKey', async () => {
    setup();
    // Pick a subset of lanes; the whitelist is the only lane cap (no max-lane field).
    await fireEvent.click(screen.getByTestId('lane-picker-open'));
    await fireEvent.click(screen.getByLabelText('economy'));
    await fireEvent.click(screen.getByLabelText('balanced'));
    // Each pick shows as a removable chip.
    expect(screen.getAllByTestId('lane-chip').map((chip) => chip.textContent?.trim())).toEqual([
      'economy ×',
      'balanced ×',
    ]);
    await fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await fireEvent.input(screen.getByLabelText('Blocked models'), {
      target: { value: 'gpt-4o\nanthropic/claude-sonnet-4-6' },
    });
    await fireEvent.click(screen.getByLabelText('allow client-requested Fast mode'));
    await fireEvent.click(screen.getByRole('button', { name: /create key/i }));

    await waitFor(() => expect(createKey).toHaveBeenCalledTimes(1));
    const input = createKey.mock.calls[0][0];
    expect(input.allowed_lanes).toEqual(['economy', 'balanced']);
    expect(input.blocked_models).toEqual(['gpt-4o', 'anthropic/claude-sonnet-4-6']);
    expect(input.allow_custom_model).toBe(false);
    expect(input.allow_fast_mode).toBe(true);
  });

  it('requires a selected client when restricted and submits the independent policy', async () => {
    setup();
    await fireEvent.click(screen.getByLabelText('Restrict clients'));
    await fireEvent.click(screen.getByRole('button', { name: /create key/i }));
    expect(createKey).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByLabelText('Codex App'));
    await fireEvent.click(screen.getByRole('button', { name: /create key/i }));
    await waitFor(() => expect(createKey).toHaveBeenCalledTimes(1));
    expect(createKey.mock.calls[0][0].client_policy).toEqual({ allowed_clients: ['codex_app'] });
    expect(createKey.mock.calls[0][0].blocked_models).toBeUndefined();
  });

  it('omits allowed_lanes when no lane is checked (no whitelist = any lane)', async () => {
    setup();
    await fireEvent.click(screen.getByRole('button', { name: /create key/i }));

    await waitFor(() => expect(createKey).toHaveBeenCalledTimes(1));
    const input = createKey.mock.calls[0][0];
    expect(input.allowed_lanes).toBeUndefined();
  });

  it('submits per-key rate limits when filled, and omits them when left blank', async () => {
    setup();
    await openSection(/^Rate & concurrency/);
    await fireEvent.input(screen.getByLabelText(/requests per minute|rpm/i), {
      target: { value: '60' },
    });
    // Leave TPM blank -> it must be omitted (inherit the system default).
    await fireEvent.click(screen.getByRole('button', { name: /create key/i }));
    await waitFor(() => expect(createKey).toHaveBeenCalledTimes(1));
    const input = createKey.mock.calls[0][0];
    expect(input.rate_limit_rpm).toBe(60);
    expect(input.rate_limit_tpm).toBeUndefined();
  });

  it('submits a request-content override when selected', async () => {
    setup();
    await openSection(/^Request content storage/);
    await chooseValue(screen.getByLabelText('Request content storage'), 'payload');
    await fireEvent.click(screen.getByRole('button', { name: /create key/i }));
    await waitFor(() => expect(createKey).toHaveBeenCalledTimes(1));
    expect(createKey.mock.calls[0][0].request_content_mode).toBe('payload');
  });

  it('collapses the optional cap sections by default, basics stay visible', async () => {
    setup();
    // Basics (lanes + blacklist + passthrough) are immediately visible — not inside a section.
    expect(screen.getByTestId('lane-picker-open')).toBeInTheDocument();
    expect(screen.getByLabelText('Blocked models')).toBeInTheDocument();
    expect(screen.getByLabelText('allow custom model')).toBeInTheDocument();
    expect(screen.getByLabelText('allow client-requested Fast mode')).toBeInTheDocument();
    // The four optional groups are shared advanced Disclosure rows, all closed, and no
    // raw <details> is left.
    expect(document.querySelectorAll('details')).toHaveLength(0);
    const sections = document.querySelectorAll('[data-ui="disclosure"][data-kind="advanced"]');
    expect(sections).toHaveLength(4);
    for (const section of sections) expect(section.getAttribute('data-open')).toBe('false');
    // Each closed section carries a one-line state summary so the operator can
    // see "nothing configured" without expanding.
    expect(screen.getByText(/rate & concurrency/i)).toBeInTheDocument();
    expect(screen.getByText('Using system defaults')).toBeInTheDocument();
    expect(screen.getByText('No budget')).toBeInTheDocument();
  });

  it('submits budget fields edited inside a collapsed section', async () => {
    setup();
    await openSection(/^Usage budgets/);
    await fireEvent.input(screen.getByLabelText(/max spend/i), { target: { value: '5' } });
    await fireEvent.click(screen.getByRole('button', { name: /create key/i }));
    await waitFor(() => expect(createKey).toHaveBeenCalledTimes(1));
    const input = createKey.mock.calls[0][0];
    expect(input.budget_spend_usd).toBe(5);
    expect(input.budget_requests).toBeUndefined();
  });

  it('reveals the plaintext exactly once with a copy button after creation', async () => {
    setup();
    await fireEvent.click(screen.getByRole('button', { name: /create key/i }));

    await waitFor(() => expect(screen.getByTestId('plaintext-reveal')).toBeInTheDocument());
    expect(screen.getByTestId('plaintext-reveal')).toHaveTextContent(PLAINTEXT);
    expect(screen.getByRole('button', { name: /copy/i })).toBeInTheDocument();
  });

  it('offers a "Connect a client" guide carrying the freshly-minted plaintext', async () => {
    setup();
    await fireEvent.click(screen.getByRole('button', { name: /create key/i }));
    await waitFor(() => expect(screen.getByTestId('plaintext-reveal')).toBeInTheDocument());

    // The reveal step offers a guide; opening it injects the real key into a snippet
    // (one-time), so the operator can copy a complete config without leaving the flow.
    await fireEvent.click(screen.getByRole('button', { name: /connect a client/i }));
    await waitFor(() =>
      expect(screen.getByRole('dialog', { name: /connect a client/i })).toBeInTheDocument(),
    );
    expect(screen.getByTestId('snippet-claude')).toHaveTextContent(PLAINTEXT);
  });

  it('wipes the plaintext from the DOM once saved/closed — not re-viewable', async () => {
    const { oncreated, onclose } = setup();
    await fireEvent.click(screen.getByRole('button', { name: /create key/i }));
    await waitFor(() => expect(screen.getByTestId('plaintext-reveal')).toBeInTheDocument());

    // Confirm the operator has stored the secret.
    await fireEvent.click(screen.getByRole('button', { name: /saved it|done/i }));

    await waitFor(() => expect(screen.queryByTestId('plaintext-reveal')).not.toBeInTheDocument());
    expect(document.body.textContent ?? '').not.toContain(PLAINTEXT);
    // The dialog bubbles the redacted view up (prefix only) and asks to close.
    expect(oncreated).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(oncreated.mock.calls[0][0])).not.toContain(PLAINTEXT);
    // The bubbled view uses the server-minted prefix, NOT a slice of the plaintext.
    expect(oncreated.mock.calls[0][0].prefix).toBe(PREFIX);
    expect(onclose).toHaveBeenCalled();
  });

  it('renders the create form inside a dismissible modal (scrim + Escape close)', async () => {
    const { onclose } = setup();
    expect(screen.getByRole('dialog', { name: /create api key/i })).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId('modal-scrim'));
    expect(onclose).toHaveBeenCalledTimes(1);
    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(onclose).toHaveBeenCalledTimes(2);
  });

  it('locks the one-time plaintext reveal — modal is NOT dismissible (must acknowledge)', async () => {
    const { onclose } = setup();
    await fireEvent.click(screen.getByRole('button', { name: /create key/i }));
    await waitFor(() => expect(screen.getByTestId('plaintext-reveal')).toBeInTheDocument());
    // No scrim to click, and Escape must not dismiss the secret reveal.
    expect(screen.queryByTestId('modal-scrim')).not.toBeInTheDocument();
    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(onclose).not.toHaveBeenCalled();
    expect(screen.getByTestId('plaintext-reveal')).toBeInTheDocument();
  });

  it('shows an error and reveals no plaintext when createKey fails (fail-closed)', async () => {
    createKey.mockRejectedValue(new Error('400 invalid key request'));
    setup();
    await fireEvent.click(screen.getByRole('button', { name: /create key/i }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.queryByTestId('plaintext-reveal')).not.toBeInTheDocument();
    expect(document.body.textContent ?? '').not.toContain(PLAINTEXT);
  });
});

describe('weekly quota creation', () => {
  beforeEach(() => {
    createKey.mockReset();
    createKey.mockResolvedValue({ key_id: 'weekly', plaintext: PLAINTEXT, prefix: PREFIX });
  });
  it('sends an explicit seven-day anchor and rejects over-budget requests', async () => {
    setup();
    await openSection(/^Usage budgets/);
    await chooseValue(screen.getByLabelText('Budget period'), 'weekly');
    await chooseDateTime(screen.getByLabelText('Cycle start (local time)'), '2026-11-09T00:00');
    await fireEvent.input(screen.getByLabelText('Max requests'), { target: { value: '50' } });
    await fireEvent.click(screen.getByRole('button', { name: /create key/i }));
    await waitFor(() => expect(createKey).toHaveBeenCalledTimes(1));
    expect(createKey.mock.calls[0][0]).toMatchObject({
      budget_requests: 50,
      budget_weekly_anchor: new Date('2026-11-09T00:00').toISOString(),
      over_budget_behavior: 'reject',
    });
  });

  it('offers one-click "Share with a teammate": key + portal address + connect steps in one block', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    setup();
    await fireEvent.click(screen.getByRole('button', { name: /create key/i }));
    await screen.findByTestId('plaintext-reveal');

    await fireEvent.click(screen.getByTestId('share-with-teammate'));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const block = String(writeText.mock.calls[0]?.[0]);
    expect(block).toContain(PLAINTEXT);
    expect(block).toContain(`${window.location.origin}/portal/`);
    expect(block).toContain(`${window.location.origin}/v1`);
    expect(screen.getByTestId('share-with-teammate')).toHaveTextContent('Copied');
    // The plain copy-key button is still there.
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
  });
});

describe('CreateKeyDialog success screen for an admin key', () => {
  it('offers no "Share with a teammate", but still Copy and Connect', async () => {
    createKey.mockReset();
    createKey.mockResolvedValue({
      key_id: 'key_1',
      plaintext: PLAINTEXT,
      prefix: PREFIX,
      recoverable: true,
    });
    setup();
    await chooseValue(screen.getByLabelText('role'), 'root');
    await fireEvent.click(screen.getByRole('button', { name: /create key/i }));
    await screen.findByTestId('plaintext-reveal');
    expect(screen.queryByTestId('share-with-teammate')).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect a client' })).toBeInTheDocument();
  });
});

describe('CreateKeyDialog layout and lane picking', () => {
  const manyLanes = ['premium', 'economy', 'balanced', 'gpt-image', 'qwen-image', 'grok'];

  function setupMany() {
    render(CreateKeyDialog, { lanes: manyLanes, oncreated: vi.fn(), onclose: vi.fn() });
  }

  it('keeps the title and the buttons outside the one scroll area', () => {
    setupMany();
    const dialog = screen.getByRole('dialog', { name: 'Create API key' });
    const header = within(dialog).getByTestId('modal-header');
    const body = within(dialog).getByTestId('modal-body');
    const footer = within(dialog).getByTestId('modal-footer');
    expect(header).toHaveTextContent('Create API key');
    expect(footer).toContainElement(screen.getByRole('button', { name: /create key/i }));
    expect(footer).toContainElement(screen.getByRole('button', { name: 'Cancel' }));
    expect(body).toContainElement(screen.getByTestId('lane-picker'));
    expect(body.className).toContain('overflow-y-auto');
    expect(body).not.toContainElement(footer);
  });

  it('says every lane is allowed until one is chosen', async () => {
    setupMany();
    expect(screen.getByTestId('lane-picker-all')).toHaveTextContent('All lanes allowed');
    expect(screen.queryAllByTestId('lane-chip')).toHaveLength(0);
    await fireEvent.click(screen.getByTestId('lane-picker-open'));
    await fireEvent.click(screen.getByLabelText('grok'));
    expect(screen.queryByTestId('lane-picker-all')).not.toBeInTheDocument();
  });

  it('searches the lane list and picks from the match', async () => {
    setupMany();
    await fireEvent.click(screen.getByTestId('lane-picker-open'));
    await fireEvent.input(screen.getByTestId('lane-search'), { target: { value: 'image' } });
    const options = within(screen.getByTestId('lane-options'));
    expect(options.getAllByRole('checkbox')).toHaveLength(2);
    expect(options.getByText('gpt-image')).toBeInTheDocument();
    expect(options.getByText('qwen-image')).toBeInTheDocument();
    expect(options.queryByText('premium')).not.toBeInTheDocument();
    await fireEvent.input(screen.getByTestId('lane-search'), { target: { value: 'zzz' } });
    expect(screen.getByText('No lanes match.')).toBeInTheDocument();
  });

  it('removes a lane with its chip and sends nothing when none is left', async () => {
    createKey.mockReset();
    createKey.mockResolvedValue({
      key_id: 'k1',
      plaintext: PLAINTEXT,
      prefix: PREFIX,
      recoverable: true,
    });
    setupMany();
    await fireEvent.click(screen.getByTestId('lane-picker-open'));
    await fireEvent.click(screen.getByLabelText('economy'));
    await fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await fireEvent.click(screen.getByRole('button', { name: 'Remove economy' }));
    expect(screen.queryAllByTestId('lane-chip')).toHaveLength(0);
    await fireEvent.click(screen.getByRole('button', { name: /create key/i }));
    await waitFor(() => expect(createKey).toHaveBeenCalledTimes(1));
    expect(createKey.mock.calls[0][0].allowed_lanes).toBeUndefined();
  });
});
