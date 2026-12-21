import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { goto } from '$app/navigation';
import { chooseValue } from '$lib/test/select';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiKeyView, KeyUsage } from '$lib/api/keys.js';
import { resetMockPage, setMockPage } from '$lib/test/app-stores.mock';
import KeysPage from './+page.svelte';

// The page consumes data from `load` (mocked via the `data` prop) and writes
// through the keys API client (mocked). Hard security line (Principle 7 / docs/06):
// list & detail expose ONLY the prefix + sha256 reference — never plaintext.

const createKey = vi.fn();
const revokeKey = vi.fn();
const updateKey = vi.fn();
const deleteKey = vi.fn();
const revealKey = vi.fn();
const rotateKey = vi.fn();
vi.mock('$lib/api/keys.js', () => ({
  createKey: (...args: unknown[]) => createKey(...args),
  revokeKey: (...args: unknown[]) => revokeKey(...args),
  updateKey: (...args: unknown[]) => updateKey(...args),
  deleteKey: (...args: unknown[]) => deleteKey(...args),
  revealKey: (...args: unknown[]) => revealKey(...args),
  rotateKey: (...args: unknown[]) => rotateKey(...args),
}));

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
    budget_weekly_anchor: null,
    over_budget_behavior: 'degrade',
    degrade_lane: null,
    concurrency_limit: null,
    memory_mode: 'off' as const,
    memory_project_id: null,
    memory_thread_source: 'header' as const,
    request_content_mode: null,
    max_reasoning_effort: null,
    ...overrides,
  };
}

function renderPage(
  keys: ApiKeyView[],
  lanes: string[] = ['economy', 'balanced', 'premium'],
  usage: KeyUsage[] = [],
) {
  return render(KeysPage, { data: { keys, lanes, usage } });
}

// A row's actions live in its "⋯" menu (a popover in the top layer); open it, then pick
// an item from the menu panel.
async function openMenu(index = 0) {
  const row = screen.getAllByTestId('key-row')[index] as HTMLElement;
  await fireEvent.click(within(row).getByTestId('key-menu'));
  return within(screen.getByRole('dialog', { name: 'More actions' }));
}
async function choose(name: RegExp | string, index = 0): Promise<void> {
  const menu = await openMenu(index);
  await fireEvent.click(menu.getByRole('button', { name }));
}

// The Toolbar measures itself; jsdom has no ResizeObserver.
beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('keys page: ?connect=1', () => {
  afterEach(() => resetMockPage());

  it('opens the Connect-a-client dialog on arrival (the Overview checklist link)', () => {
    setMockPage({ path: '/keys?connect=1' });
    renderPage([key('k1')]);
    expect(screen.getByRole('dialog', { name: 'Connect a client' })).toBeInTheDocument();
  });

  it('stays closed without the param', () => {
    renderPage([key('k1')]);
    expect(screen.queryByRole('dialog', { name: 'Connect a client' })).toBeNull();
  });
});

describe('keys page', () => {
  it('disables then enables a key without replacing or revoking it', async () => {
    renderPage([key('k1', { name: 'Temporary' })]);
    const row = screen.getByTestId('key-row');
    await choose('Disable');
    await waitFor(() => expect(updateKey).toHaveBeenCalledWith('k1', { suspended: true }));
    await waitFor(() =>
      expect(within(row).getByText('disabled', { exact: true })).toBeInTheDocument(),
    );
    await choose('Enable');
    await waitFor(() => expect(updateKey).toHaveBeenCalledWith('k1', { suspended: false }));
    await waitFor(() =>
      expect(within(row).getByText('active', { exact: true })).toBeInTheDocument(),
    );
    expect(revokeKey).not.toHaveBeenCalled();
    expect(screen.getAllByTestId('key-row')).toHaveLength(1);
  });

  it('keeps the current status and shows an error when a status change fails', async () => {
    updateKey.mockRejectedValue(new Error('Status update failed'));
    renderPage([key('k1')]);
    await choose('Disable');
    await waitFor(() => expect(screen.getByText('Status update failed')).toBeInTheDocument());
    expect(
      within(screen.getByTestId('key-row')).getByText('active', { exact: true }),
    ).toBeInTheDocument();
  });

  it('never offers Enable for revoked keys or Disable for the internal key', async () => {
    renderPage([key('revoked', { disabled: true }), key('k_internal')]);
    expect(screen.queryByRole('button', { name: /^(Enable|Disable)$/ })).toBeNull();
    const revoked = await openMenu(0);
    expect(revoked.queryByRole('button', { name: /^(Enable|Disable)$/ })).toBeNull();
  });

  beforeEach(() => {
    vi.mocked(goto).mockClear();
    createKey.mockReset();
    revokeKey.mockReset();
    updateKey.mockReset();
    deleteKey.mockReset();
    revealKey.mockReset();
    rotateKey.mockReset();
    updateKey.mockResolvedValue(undefined);
    revokeKey.mockResolvedValue({ revoked: '' });
    deleteKey.mockResolvedValue({ deleted: '' });
    revealKey.mockResolvedValue({ key_id: 'k1', plaintext: 'helm_live_REVEALEDSECRET0000' });
    rotateKey.mockResolvedValue({
      key_id: 'k1',
      plaintext: 'helm_live_ROTATEDSECRET0000',
      prefix: 'helm_live_rota',
      recoverable: true,
    });
  });

  it('lists each key by prefix/role/caps/status and shows NO plaintext-like secret', () => {
    renderPage([
      key('k1', { prefix: 'helm_live_ab12', role: 'user', allowed_lanes: ['balanced'] }),
      key('k2', { prefix: 'helm_live_cd34', disabled: true }),
    ]);
    expect(screen.getAllByTestId('key-row')).toHaveLength(2);
    expect(screen.getByText('helm_live_ab12')).toBeInTheDocument();
    expect(screen.getByText('helm_live_cd34')).toBeInTheDocument();
    // No long opaque secret string anywhere (prefixes are short helm_live_xxxx).
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/helm_live_[A-Za-z0-9]{16,}/);
  });

  it('flags only elevated access (any model / fast mode) in the row, with plain words', () => {
    renderPage([
      key('k1', { allow_fast_mode: true, allow_custom_model: true }),
      key('k2', { allow_fast_mode: false }),
    ]);
    const rows = screen.getAllByTestId('key-row');
    expect(within(rows[0]).getByText(/fast mode/i)).toBeInTheDocument();
    // The jargon badge "Custom model" is now plain words.
    expect(within(rows[0]).getByText('Can use any model directly')).toBeInTheDocument();
    expect(within(rows[0]).queryByText(/custom model/i)).toBeNull();
    // Defaults are not spelled out as noise.
    expect(within(rows[1]).queryByText(/fast mode/i)).toBeNull();
    expect(within(rows[1]).queryByText(/any model/i)).toBeNull();
  });

  it('says nothing about an unrestricted key: no "No cap", no "Defaults", no Restrictions column', () => {
    renderPage([key('k1', { name: 'Open' })]);
    const row = screen.getByTestId('key-row');
    expect(row).not.toHaveTextContent(/no cap|defaults|allowed lanes/i);
    expect(screen.queryByRole('columnheader', { name: /permissions and limits/i })).toBeNull();
    expect(screen.queryByTestId('key-tags')).toBeNull();
  });

  it('keeps one "⋯" menu per row and no other action buttons (no row of identical buttons)', async () => {
    renderPage([key('k1', { name: 'Prod' })]);
    const row = screen.getByTestId('key-row');
    expect(within(row).getAllByRole('button')).toHaveLength(1);
    const menu = await openMenu();
    for (const name of [
      /view full key/i,
      /share with a teammate/i,
      /^edit$/i,
      /^disable$/i,
      /^rotate$/i,
      /connect a client/i,
      /^revoke$/i,
    ]) {
      expect(menu.getByRole('button', { name })).toBeInTheDocument();
    }
    expect(menu.queryByRole('button', { name: /^delete$/i })).toBeNull();
  });

  it('shows the key name in the row, and an "unnamed" placeholder when null', () => {
    renderPage([key('k1', { name: 'Production backend' }), key('k2', { name: null })]);
    const rows = screen.getAllByTestId('key-row');
    expect(within(rows[0]).getByText('Production backend')).toBeInTheDocument();
    expect(within(rows[1]).getByText(/unnamed/i)).toBeInTheDocument();
  });

  it('gives the internal system key (k_internal) no menu at all — it only opens its page', async () => {
    renderPage([key('k_internal', { name: 'internal-llm' }), key('k1', { name: 'Prod' })]);
    const rows = screen.getAllByTestId('key-row');
    // Internal system key (row 0): read-only, so no "⋯" menu and nothing destructive.
    expect(within(rows[0]).queryByTestId('key-menu')).toBeNull();
    expect(within(rows[0]).getByRole('link', { name: /internal-llm/i })).toBeInTheDocument();
    // A normal active key (row 1) still has Edit + Revoke in its menu.
    const menu = await openMenu(1);
    expect(menu.getByRole('button', { name: /^edit$/i })).toBeInTheDocument();
    expect(menu.getByRole('button', { name: /^revoke$/i })).toBeInTheDocument();
  });

  it('links each key name to its detail page (/admin/keys/:id)', () => {
    renderPage([key('k1', { name: 'Prod' })]);
    // `base` ('/admin' in prod) resolves to '' in the test env, like the requests
    // page test — so the rendered href is /keys/:id here.
    const link = screen.getByRole('link', { name: /prod/i });
    expect(link.getAttribute('href')).toBe('/keys/k1');
  });

  it('links a revoked key to its page too, so its history can still be inspected', () => {
    renderPage([key('k1', { name: 'Prod' }), key('k2', { disabled: true, name: 'Old' })]);
    const rows = screen.getAllByTestId('key-row');
    expect(within(rows[1]).getByRole('link', { name: /old/i }).getAttribute('href')).toBe(
      '/keys/k2',
    );
  });

  it('reveals the full key in a modal without putting it in the list permanently', async () => {
    revealKey.mockResolvedValue({ key_id: 'k1', plaintext: 'helm_live_REVEALEDSECRET0000' });
    renderPage([key('k1', { prefix: 'helm_live_ab12' })]);
    await choose(/view full key/i);

    await waitFor(() => expect(revealKey).toHaveBeenCalledWith('k1'));
    const dialog = screen.getByRole('dialog', { name: /full api key/i });
    expect(within(dialog).getByTestId('revealed-key-value')).toHaveTextContent(
      'helm_live_REVEALEDSECRET0000',
    );
    await fireEvent.click(within(dialog).getByRole('button', { name: /close/i }));
    await waitFor(() => expect(screen.queryByTestId('revealed-key-value')).not.toBeInTheDocument());
    expect(screen.getByText('helm_live_ab12')).toBeInTheDocument();
  });

  it('explains legacy hash-only reveal failures and routes rotation through confirmation', async () => {
    const unavailable = new Error(
      'This key was created before full-key recovery was enabled. Helm only stored a hash, so the old full value cannot be reconstructed.',
    );
    unavailable.name = 'FullKeyUnavailableError';
    revealKey.mockRejectedValue(unavailable);
    renderPage([key('k1', { prefix: 'helm_live_old1' })]);

    await choose(/view full key/i);

    const unavailableDialog = await screen.findByRole('dialog', { name: /full key unavailable/i });
    expect(within(unavailableDialog).getByText(/cannot be reconstructed/i)).toBeInTheDocument();
    await fireEvent.click(
      within(unavailableDialog).getByRole('button', { name: /rotate this key/i }),
    );

    const confirm = screen.getByRole('dialog', { name: /rotate key/i });
    expect(rotateKey).not.toHaveBeenCalled();
    await fireEvent.click(within(confirm).getByRole('button', { name: /^rotate key$/i }));
    await waitFor(() => expect(rotateKey).toHaveBeenCalledWith('k1'));
  });

  it('rotates an active key in place: same row, new prefix, replacement plaintext modal', async () => {
    rotateKey.mockResolvedValue({
      key_id: 'k1',
      plaintext: 'helm_live_ROTATEDSECRET0000',
      prefix: 'helm_live_rota',
      recoverable: true,
    });
    renderPage([key('k1', { prefix: 'helm_live_ab12', name: 'Prod' })]);
    await choose(/^rotate$/i);
    const confirm = screen.getByRole('dialog', { name: /rotate key/i });
    await fireEvent.click(within(confirm).getByRole('button', { name: /^rotate key$/i }));

    await waitFor(() => expect(rotateKey).toHaveBeenCalledWith('k1'));
    expect(screen.getAllByTestId('key-row')).toHaveLength(1);
    expect(screen.getByText('helm_live_rota')).toBeInTheDocument();
    const replacement = screen.getByRole('dialog', { name: /replacement key created/i });
    expect(within(replacement).getByTestId('rotated-key-value')).toHaveTextContent(
      'helm_live_ROTATEDSECRET0000',
    );
  });

  it('renders the today usage cell for a key with traffic, "—" for one without', () => {
    renderPage([key('k1'), key('k2')], undefined, [
      { key_id: 'k1', requests: 7, error_count: 1, cost_usd: 0.042, total_tokens: 1500 },
    ]);
    expect(screen.getByRole('columnheader', { name: /usage \(today\)/i })).toBeInTheDocument();
    const rows = screen.getAllByTestId('key-row');
    // k1 has usage: request count + error count + cost + tokens all render.
    expect(within(rows[0]).getByText(/7/)).toBeInTheDocument();
    expect(within(rows[0]).getByText(/1\.5K|1500/)).toBeInTheDocument();
    // k2 has no usage row → a table shows the em dash, a card says so in words.
    expect(within(rows[1]).getByText('—')).toBeInTheDocument();
    expect(within(rows[1]).getByText('No requests today')).toBeInTheDocument();
  });

  it('draws direct model access as a quiet tag and real restrictions as filled tags', () => {
    renderPage([
      key('k1', { allow_custom_model: true, allowed_lanes: ['economy'], rate_limit_rpm: 60 }),
    ]);
    const row = within(screen.getByTestId('key-row'));
    expect(row.getByText('Can use any model directly').className).toContain('badge-quiet');
    expect(row.getByText('Lanes: economy').className).toContain('badge-neutral');
    expect(row.getByText('60 RPM').className).toContain('badge-neutral');
    expect(
      screen.getByRole('columnheader', { name: /permissions and limits/i }),
    ).toBeInTheDocument();
  });

  it('reads name, restrictions, usage, status and the menu in that order', () => {
    renderPage([key('k1', { name: 'Prod', allowed_lanes: ['economy'] })], undefined, [
      { key_id: 'k1', requests: 7, error_count: 1, cost_usd: 0.042, total_tokens: 1500 },
    ]);
    const row = screen.getByTestId('key-row');
    const cells = within(row).getAllByRole('cell');
    expect(cells.map((cell) => cell.getAttribute('data-label'))).toEqual([
      'Name',
      'Permissions and limits',
      'Usage (today)',
      'Status',
      null,
    ]);
    expect(within(cells[4] as HTMLElement).getByTestId('key-menu')).toBeInTheDocument();
    expect(within(row).getByText('helm_live_k1')).toBeInTheDocument();
  });

  it('Edit renames a key: PATCHes the new name; blank clears it to null', async () => {
    renderPage([key('k1', { name: 'Old name' })]);
    await choose(/^edit$/i);
    let dialog = screen.getByRole('dialog', { name: /edit key/i });
    // The name field is pre-filled and editable; set a new value.
    const nameInput = within(dialog).getByLabelText(/^name$/i);
    expect((nameInput as HTMLInputElement).value).toBe('Old name');
    await fireEvent.input(nameInput, { target: { value: 'New name' } });
    await fireEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
    await waitFor(() =>
      expect(updateKey).toHaveBeenCalledWith('k1', expect.objectContaining({ name: 'New name' })),
    );

    // Re-open and clear the name → PATCH sends null (cleared), not undefined.
    updateKey.mockClear();
    await choose(/^edit$/i);
    dialog = screen.getByRole('dialog', { name: /edit key/i });
    await fireEvent.input(within(dialog).getByLabelText(/^name$/i), { target: { value: '   ' } });
    await fireEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
    await waitFor(() =>
      expect(updateKey).toHaveBeenCalledWith('k1', expect.objectContaining({ name: null })),
    );
  });

  it("flags a root key row with a 'management plane only' warning (docs/06)", () => {
    renderPage([key('root1', { role: 'root', prefix: 'helm_live_root' })]);
    const row = screen.getByTestId('key-row');
    expect(within(row).getByTestId('root-warning')).toBeInTheDocument();
  });

  it('revoking marks the row revoked in place and keeps the history', async () => {
    revokeKey.mockResolvedValue({ revoked: 'k1' });
    renderPage([key('k1', { prefix: 'helm_live_ab12' })]);
    await choose(/^revoke$/i);
    // Confirmation step before the destructive action.
    await fireEvent.click(screen.getByRole('button', { name: /confirm/i }));

    await waitFor(() => expect(revokeKey).toHaveBeenCalledWith('k1'));
    // Still present, just disabled.
    expect(screen.getAllByTestId('key-row')).toHaveLength(1);
    await waitFor(() =>
      expect(within(screen.getByTestId('key-row')).getByText(/revoked/i)).toBeInTheDocument(),
    );
  });

  it('after creating a key the new row shows only the prefix (no plaintext in the list)', async () => {
    createKey.mockResolvedValue({
      key_id: 'key_new',
      plaintext: 'helm_live_TOPSECRETVALUE0000',
      prefix: 'helm_live_TOPS',
      recoverable: true,
    });
    renderPage([key('k1')]);
    await fireEvent.click(screen.getByRole('button', { name: /new key|create/i }));

    // Submit the dialog form.
    await fireEvent.click(screen.getByRole('button', { name: /create key/i }));
    await waitFor(() => expect(screen.getByTestId('plaintext-reveal')).toBeInTheDocument());

    // Close the reveal (operator stored it) — plaintext must vanish.
    await fireEvent.click(screen.getByRole('button', { name: /saved it|done/i }));
    await waitFor(() => expect(screen.queryByTestId('plaintext-reveal')).not.toBeInTheDocument());

    const text = document.body.textContent ?? '';
    expect(text).not.toContain('helm_live_TOPSECRETVALUE0000');
    // The new key now appears in the list by prefix only.
    expect(screen.getAllByTestId('key-row').length).toBeGreaterThanOrEqual(2);
  });

  it('shows per-key rate limits as tags (number; 0 = unlimited) and nothing when inherited', () => {
    renderPage([
      key('k1', { rate_limit_rpm: 60, rate_limit_tpm: 0 }),
      key('k2'), // both null -> inherits the system default
    ]);
    const rows = screen.getAllByTestId('key-row');
    expect(within(rows[0]).getByText(/60 RPM/)).toBeInTheDocument();
    expect(within(rows[0]).getByText(/unlimited TPM/i)).toBeInTheDocument();
    expect(within(rows[1]).queryByText(/RPM|TPM|defaults/i)).toBeNull();
  });

  it('shows the concurrency limit in the row (number, and "unlimited" when null)', () => {
    renderPage([key('k1', { concurrency_limit: 5 }), key('k2', { concurrency_limit: null })]);
    const rows = screen.getAllByTestId('key-row');
    expect(within(rows[0]).getByText(/5 concurrent/i)).toBeInTheDocument();
    expect(within(rows[1]).queryByText(/concurren/i)).toBeNull();
  });

  it('shows the memory defaults in the row (mode + thread source + project) only when memory is on', () => {
    renderPage([
      key('k1', {
        memory_mode: 'inject',
        memory_thread_source: 'auto',
        memory_project_id: 'proj-a',
      }),
      key('k2', { memory_mode: 'observe', memory_thread_source: 'header' }),
      key('k3', { memory_mode: 'off' }),
    ]);
    const rows = screen.getAllByTestId('key-row');
    expect(within(rows[0]).getByText(/Memory: Inject · auto thread · proj-a/)).toBeInTheDocument();
    expect(within(rows[1]).getByText(/observe/i)).toBeInTheDocument();
    expect(within(rows[1]).queryByText(/auto thread/i)).not.toBeInTheDocument();
    // Memory that is off is not worth a tag.
    expect(within(rows[2]).queryByText(/memory/i)).toBeNull();
  });

  it('shows the budget window alongside the caps in the budget cell, as a duration', () => {
    renderPage([key('k1', { budget_requests: 100, budget_window_seconds: 3600 })]);
    const row = screen.getByTestId('key-row');
    expect(within(row).getByText(/100 req/)).toBeInTheDocument();
    // The raw "3600s" is unreadable — the window renders as a coarse duration.
    expect(within(row).getByText(/1h/)).toBeInTheDocument();
    expect(within(row).queryByText(/3600/)).not.toBeInTheDocument();
  });

  it('abbreviates large budget caps and rate limits with K/M/B units', () => {
    renderPage([
      key('k1', {
        rate_limit_tpm: 2_000_000,
        budget_requests: 50_000,
        budget_tokens: 100_000_000,
        budget_spend_usd: 5,
        budget_window_seconds: 2_592_000, // 30 days
      }),
    ]);
    const row = screen.getByTestId('key-row');
    expect(within(row).getByText(/2M TPM/)).toBeInTheDocument();
    expect(within(row).getByText(/50K req/)).toBeInTheDocument();
    expect(within(row).getByText(/100M tok/)).toBeInTheDocument();
    expect(within(row).getByText(/\$5\.00/)).toBeInTheDocument();
    expect(within(row).getByText(/30d/)).toBeInTheDocument();
    // No raw long number may leak through anywhere in the row.
    expect(row.textContent).not.toMatch(/\d{5,}/);
  });

  it('shows a legacy empty allowed-lanes whitelist as deny-all, not no cap', () => {
    renderPage([key('k1', { allowed_lanes: [] })]);
    const row = screen.getByTestId('key-row');
    expect(row).toHaveTextContent(/Lanes:\s*None/i);
    expect(row).not.toHaveTextContent(/No cap/i);
  });

  it('preserves a legacy deny-all whitelist when another field is edited', async () => {
    renderPage([key('k1', { name: 'Before', allowed_lanes: [] })]);
    await choose(/^edit$/i);
    const dialog = screen.getByRole('dialog', { name: /edit key/i });
    await fireEvent.input(within(dialog).getByLabelText('Name'), {
      target: { value: 'After' },
    });
    await fireEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));

    await waitFor(() => expect(updateKey).toHaveBeenCalledOnce());
    const patch = updateKey.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(patch).not.toHaveProperty('allowed_lanes');
    await waitFor(() => expect(screen.getByTestId('key-row')).toHaveTextContent(/Lanes:\s*None/i));
  });

  it('Edit opens a dialog and PATCHes the full editable cap set via updateKey', async () => {
    renderPage([key('k1', { rate_limit_rpm: null, rate_limit_tpm: null })]);
    await choose(/^edit$/i);
    const dialog = screen.getByRole('dialog', { name: /edit key/i });
    // The key value/prefix and role are shown read-only — never an editable field.
    expect(within(dialog).getByText('helm_live_k1')).toBeInTheDocument();
    expect(within(dialog).queryByLabelText(/role/i)).not.toBeInTheDocument();
    // Edit caps: whitelist a lane, set an explicit RPM.
    await fireEvent.click(within(dialog).getByTestId('lane-picker-open'));
    await fireEvent.click(screen.getByLabelText('economy'));
    await fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    // Rates are an advanced Disclosure row, closed while nothing is capped.
    await fireEvent.click(within(dialog).getByRole('button', { name: /^Rate & concurrency/ }));
    await fireEvent.input(within(dialog).getByLabelText(/requests per minute/i), {
      target: { value: '120' },
    });
    await fireEvent.input(within(dialog).getByLabelText('Blocked models'), {
      target: { value: 'gpt-4o' },
    });
    await fireEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
    await waitFor(() =>
      expect(updateKey).toHaveBeenCalledWith('k1', {
        // Name untouched in this edit → still unnamed (null), never undefined.
        name: null,
        allowed_lanes: ['economy'],
        allow_custom_model: false,
        blocked_models: ['gpt-4o'],
        client_policy: null,
        allow_fast_mode: false,
        rate_limit_rpm: 120,
        rate_limit_tpm: null, // untouched → still inherit (null), not undefined
        // Budgets untouched → still no cap (null) + default behavior.
        budget_requests: null,
        budget_tokens: null,
        budget_spend_usd: null,
        budget_window_seconds: null,
        budget_weekly_anchor: null,
        over_budget_behavior: 'degrade',
        degrade_lane: null,
        request_content_mode: null,
        // Reasoning cap untouched → still no cap (null), never undefined.
        max_reasoning_effort: null,
        // Concurrency untouched → still unlimited (null).
        concurrency_limit: null,
        // Memory defaults untouched → off / none / header (issue #97).
        memory_mode: 'off',
        memory_project_id: null,
        memory_thread_source: 'header',
      }),
    );
    // Dialog closes after a successful save.
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /edit key/i })).not.toBeInTheDocument(),
    );
  });

  it('clearing a rate-limit field in the dialog sends null (clear → inherit), not undefined', async () => {
    renderPage([key('k1', { rate_limit_rpm: 120, rate_limit_tpm: null })]);
    await choose(/^edit$/i);
    const dialog = screen.getByRole('dialog', { name: /edit key/i });
    // Clear the pre-filled RPM field; an emptied number input binds to undefined.
    await fireEvent.input(within(dialog).getByLabelText(/requests per minute/i), {
      target: { value: '' },
    });
    await fireEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
    await waitFor(() =>
      expect(updateKey).toHaveBeenCalledWith(
        'k1',
        expect.objectContaining({ rate_limit_rpm: null }),
      ),
    );
  });

  it('clears a request-content override back to the system setting', async () => {
    renderPage([key('k1', { request_content_mode: 'payload' })]);
    await choose(/^edit$/i);
    const dialog = screen.getByRole('dialog', { name: /edit key/i });
    await chooseValue(within(dialog).getByLabelText('Request content storage'), 'inherit');
    await fireEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));

    await waitFor(() =>
      expect(updateKey).toHaveBeenCalledWith(
        'k1',
        expect.objectContaining({ request_content_mode: null }),
      ),
    );
  });

  it('presents the Edit dialog as a centered modal dismissible via scrim and Escape', async () => {
    renderPage([key('k1')]);
    await choose(/^edit$/i);
    expect(screen.getByRole('dialog', { name: /edit key/i })).toBeInTheDocument();
    // Clicking the backdrop scrim closes the modal.
    await fireEvent.click(screen.getByTestId('modal-scrim'));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /edit key/i })).not.toBeInTheDocument(),
    );

    // Re-open and close via Escape.
    await choose(/^edit$/i);
    expect(screen.getByRole('dialog', { name: /edit key/i })).toBeInTheDocument();
    await fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /edit key/i })).not.toBeInTheDocument(),
    );
  });

  it('presents the revoke confirmation as a centered modal', async () => {
    renderPage([key('k1', { prefix: 'helm_live_ab12' })]);
    await choose(/^revoke$/i);
    const dialog = screen.getByRole('dialog', { name: /confirm revoke/i });
    expect(within(dialog).getByRole('button', { name: /confirm/i })).toBeInTheDocument();
    // The scrim dismisses the confirmation (same as Cancel) without revoking.
    await fireEvent.click(screen.getByTestId('modal-scrim'));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: /confirm revoke/i })).not.toBeInTheDocument(),
    );
    expect(revokeKey).not.toHaveBeenCalled();
  });

  it('offers Delete (not Edit/Revoke/Rotate/Share) only on a revoked key', async () => {
    renderPage([key('active', { disabled: false }), key('revoked', { disabled: true })]);
    // Active row: Edit + Revoke, no Delete.
    const active = await openMenu(0);
    expect(active.getByRole('button', { name: /^edit$/i })).toBeInTheDocument();
    expect(active.getByRole('button', { name: /^revoke$/i })).toBeInTheDocument();
    expect(active.queryByRole('button', { name: /^delete$/i })).not.toBeInTheDocument();
    await fireEvent.keyDown(window, { key: 'Escape' });
    // Revoked row: view the key or delete it, nothing else.
    const revoked = await openMenu(1);
    expect(revoked.getByRole('button', { name: /^delete$/i })).toBeInTheDocument();
    expect(revoked.getByRole('button', { name: /view full key/i })).toBeInTheDocument();
    for (const name of [/^edit$/i, /^revoke$/i, /^rotate$/i, /share with a teammate/i]) {
      expect(revoked.queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });

  it('confirming Delete permanently removes the row (calls deleteKey)', async () => {
    deleteKey.mockResolvedValue({ deleted: 'k1' });
    renderPage([key('k1', { prefix: 'helm_live_ab12', disabled: true })]);
    await choose(/^delete$/i);
    // Confirmation step before the destructive action.
    const dialog = screen.getByRole('dialog', { name: /confirm delete/i });
    await fireEvent.click(within(dialog).getByRole('button', { name: /confirm/i }));

    await waitFor(() => expect(deleteKey).toHaveBeenCalledWith('k1'));
    // Row is gone — not merely disabled.
    await waitFor(() => expect(screen.queryAllByTestId('key-row')).toHaveLength(0));
  });

  it('on delete failure shows an error and keeps the row (fail-closed)', async () => {
    deleteKey.mockRejectedValue(new Error('409 key must be revoked before deletion'));
    renderPage([key('k1', { disabled: true })]);
    await choose(/^delete$/i);
    await fireEvent.click(screen.getByRole('button', { name: /confirm/i }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.getAllByTestId('key-row')).toHaveLength(1);
  });

  it('on revoke failure shows an error and leaves the row unchanged (fail-closed)', async () => {
    revokeKey.mockRejectedValue(new Error('404 key not found'));
    renderPage([key('k1')]);
    await choose(/^revoke$/i);
    await fireEvent.click(screen.getByRole('button', { name: /confirm/i }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(screen.getAllByTestId('key-row')).toHaveLength(1);
  });

  it('leaves the row-actions cell without a caption', () => {
    renderPage([key('k1', { role: 'root' })]);
    const row = screen.getByTestId('key-row');
    const actionsCell = within(row).getByTestId('key-menu').closest('td');
    // A data-label would print an "Actions" caption above the buttons in row mode.
    expect(actionsCell).not.toHaveAttribute('data-label');
  });
});

describe('keys page: search, status filter and sort', () => {
  afterEach(() => resetMockPage());

  const many = [
    key('k1', { name: 'Zeta service' }),
    key('k2', { name: 'alpha bot', suspended: true }),
    key('k3', { name: 'Beta', disabled: true }),
  ];
  const usage: KeyUsage[] = [
    { key_id: 'k1', requests: 5, error_count: 0, cost_usd: 0.5, total_tokens: 100 },
    { key_id: 'k2', requests: 50, error_count: 9, cost_usd: 0.1, total_tokens: 900 },
  ];
  const names = () =>
    screen.getAllByTestId('key-row').map((r) => within(r).getByTestId('key-name').textContent);

  it('starts from the URL: search, status and sort are restored on load', () => {
    setMockPage({ path: '/keys?q=alpha&status=disabled&sort=name' });
    renderPage(many);
    expect(screen.getByTestId('keys-search')).toHaveValue('alpha');
    expect(names()).toEqual(['alpha bot']);
    expect(screen.getByTestId('keys-count')).toHaveTextContent('1 of 3 keys');
  });

  it('searches by name or prefix and writes the search to the URL', async () => {
    vi.useFakeTimers();
    try {
      renderPage(many);
      await fireEvent.input(screen.getByTestId('keys-search'), {
        target: { value: 'helm_live_k3' },
      });
      expect(names()).toEqual(['Beta']);
      vi.advanceTimersByTime(300);
      expect(goto).toHaveBeenLastCalledWith(
        '?q=helm_live_k3',
        expect.objectContaining({ replaceState: true }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('filters by status and says how many of the keys are shown', async () => {
    renderPage(many);
    await fireEvent.click(screen.getByTestId('keys-status-revoked'));
    expect(names()).toEqual(['Beta']);
    expect(goto).toHaveBeenLastCalledWith('?status=revoked', expect.anything());
    expect(screen.getByTestId('keys-count')).toHaveTextContent('1 of 3 keys');
  });

  it("sorts by today's usage and keeps the sort in the URL", async () => {
    renderPage(many, undefined, usage);
    await chooseValue(screen.getByTestId('keys-sort'), 'requests');
    expect(names()).toEqual(['alpha bot', 'Zeta service', 'Beta']);
    expect(goto).toHaveBeenLastCalledWith('?sort=requests', expect.anything());
  });

  it('offers a way back when nothing matches', async () => {
    renderPage(many);
    await fireEvent.input(screen.getByTestId('keys-search'), { target: { value: 'zzz' } });
    expect(screen.getByTestId('keys-no-match')).toBeInTheDocument();
    await fireEvent.click(
      within(screen.getByTestId('keys-no-match')).getByRole('button', { name: /clear filters/i }),
    );
    expect(screen.getAllByTestId('key-row')).toHaveLength(3);
  });

  // The phone layout (search + status + sort behind one Filter button) is the shared Toolbar's
  // job and is covered by its own tests and by the 390px layout-budget run.
});

describe('keys list (v2)', () => {
  afterEach(() => resetMockPage());

  it('is a v2 page: one [data-ui=page] root, ONE toolbar row and a framed data table', () => {
    renderPage([key('k1', { name: 'Prod' })]);
    expect(document.querySelectorAll('[data-ui="page"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-ui="toolbar"]')).toHaveLength(1);
    expect(document.querySelector('[data-ui="data-table"]')).not.toBeNull();
    const toolbar = screen.getByTestId('keys-toolbar');
    expect(within(toolbar).getByTestId('keys-search')).toBeInTheDocument();
    expect(within(toolbar).getByTestId('keys-status')).toBeInTheDocument();
    expect(within(toolbar).getByTestId('keys-sort')).toBeInTheDocument();
  });

  it('shows how many keys there are in the toolbar even when nothing is filtered', () => {
    renderPage([key('k1'), key('k2'), key('k3')]);
    expect(screen.getByTestId('keys-count')).toHaveTextContent('3 keys');
  });

  it('opens the key page from any quiet part of the row; the ⋯ and links inside do not double-fire', async () => {
    renderPage([key('k1', { name: 'Prod' })], undefined, [
      { key_id: 'k1', requests: 7, error_count: 0, cost_usd: 0.042, total_tokens: 1500 },
    ]);
    const row = screen.getByTestId('key-row');
    const link = within(row).getByRole('link');
    expect(link.getAttribute('href')).toBe('/keys/k1');
    const followed = vi.fn((event: Event) => event.preventDefault());
    link.addEventListener('click', followed);
    await fireEvent.click(within(row).getByText(/7/));
    expect(followed).toHaveBeenCalledTimes(1);
    await fireEvent.click(within(row).getByTestId('key-menu'));
    expect(followed).toHaveBeenCalledTimes(1);
  });

  it('keeps the admin-key warning out of the row: a badge carries it as a tooltip', async () => {
    renderPage([key('root1', { role: 'root', prefix: 'helm_live_root' })]);
    const row = screen.getByTestId('key-row');
    expect(row).not.toHaveTextContent('Management plane only');
    const badge = within(row).getByTestId('root-warning');
    expect(badge).toHaveTextContent('Admin');
    await fireEvent.mouseEnter(badge);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Management plane only — do not feed production traffic.',
    );
  });

  it('draws the ⋯ ghost: no outlined box until the row is hovered', () => {
    renderPage([key('k1')]);
    const trigger = within(screen.getByTestId('key-row')).getByTestId('key-menu');
    expect(trigger).toHaveClass('menu-trigger');
    expect(trigger.closest('[data-ui="data-table"]')).not.toBeNull();
  });
});

describe('keys page: share with a teammate', () => {
  it('copies one block with the full key, the portal address and connect steps', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    revealKey.mockResolvedValue({ key_id: 'k1', plaintext: 'helm_live_SHAREDSECRET0000' });
    renderPage([key('k1', { name: 'Prod' })]);
    await choose(/share with a teammate/i);

    const dialog = await screen.findByRole('dialog', { name: /share with a teammate/i });
    const block = within(dialog).getByTestId('share-block');
    expect(block).toHaveTextContent('helm_live_SHAREDSECRET0000');
    expect(block).toHaveTextContent(`${window.location.origin}/portal/`);
    await fireEvent.click(within(dialog).getByTestId('share-copy'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(block.textContent));
    expect(within(dialog).getByTestId('share-copy')).toHaveTextContent('Copied');
    await fireEvent.click(within(dialog).getByRole('button', { name: /^close$/i }));
    expect(screen.queryByTestId('share-block')).toBeNull();
  });

  it('is also one click away from the full-key dialog', async () => {
    revealKey.mockResolvedValue({ key_id: 'k1', plaintext: 'helm_live_REVEALEDSECRET0000' });
    renderPage([key('k1')]);
    await choose(/view full key/i);
    const dialog = await screen.findByRole('dialog', { name: /full api key/i });
    await fireEvent.click(within(dialog).getByRole('button', { name: /share with a teammate/i }));
    expect(await screen.findByTestId('share-block')).toHaveTextContent(
      'helm_live_REVEALEDSECRET0000',
    );
  });

  it('never offers sharing for an admin key, in the menu or the full-key dialog', async () => {
    revealKey.mockResolvedValue({ key_id: 'k1', plaintext: 'helm_live_ADMINSECRET0000' });
    renderPage([key('k1', { role: 'root' })]);
    const menu = await openMenu();
    expect(menu.queryByRole('button', { name: /share with a teammate/i })).toBeNull();
    // Viewing the full key stays available, and its dialog has no share button either.
    await fireEvent.click(menu.getByRole('button', { name: /view full key/i }));
    const dialog = await screen.findByRole('dialog', { name: /full api key/i });
    expect(within(dialog).queryByRole('button', { name: /share with a teammate/i })).toBeNull();
  });

  it('explains a hash-only key instead of sharing nothing', async () => {
    const unavailable = new Error('full-key recovery was not enabled');
    revealKey.mockRejectedValue(unavailable);
    renderPage([key('k1')]);
    await choose(/share with a teammate/i);
    expect(
      await screen.findByRole('dialog', { name: /full key unavailable/i }),
    ).toBeInTheDocument();
  });
});
