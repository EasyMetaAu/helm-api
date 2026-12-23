import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConnectMcpDialog from './ConnectMcpDialog.svelte';

// "Connect via MCP" guide on the Memory page — mirrors ConnectClientDialog but for
// Helm's memory MCP server (docs/13). The server lives at POST /mcp on the BARE
// origin (the MCP Streamable HTTP transport), authed by the same API key as a
// bearer token. The footgun guarded here is the inverse of the /v1 one: /mcp must
// sit on the bare origin, never /v1/mcp (that path is the chat surface).
//
// The base URL is read from window.location.origin (admin is same-origin with the
// gateway). The key is a copy-and-replace placeholder unless a freshly-minted
// plaintext is injected (one-time), mirroring CLAUDE.md 原则7.

const ORIGIN = 'https://helm.example.test';
const MCP_URL = `${ORIGIN}/mcp`;

function stubOrigin(value: string): void {
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, origin: value, href: `${value}/admin/memory` },
  });
}

function setup(props: { plaintextKey?: string } = {}) {
  const onclose = vi.fn();
  render(ConnectMcpDialog, { onclose, ...props });
  return { onclose };
}

describe('ConnectMcpDialog', () => {
  beforeEach(() => {
    stubOrigin(ORIGIN);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders inside a labelled, dismissible modal', async () => {
    const { onclose } = setup();
    expect(screen.getByRole('dialog', { name: /connect via mcp/i })).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId('modal-scrim'));
    expect(onclose).toHaveBeenCalledTimes(1);
  });

  it('defaults to the ChatGPT tab: server URL on the bare origin + the OAuth walkthrough', () => {
    setup();
    expect(screen.getByRole('tab', { name: /chatgpt/i })).toHaveAttribute('aria-selected', 'true');
    const url = screen.getByTestId('snippet-mcp-chatgpt').textContent ?? '';
    expect(url).toContain(MCP_URL);
    expect(url).not.toContain(`${ORIGIN}/v1`);
    // ChatGPT uses OAuth, not a bearer key — the copy block is the bare URL, and
    // the prose explains the login flow rather than a header.
    expect(url).not.toContain('Bearer');
    // The steps are a numbered list, one action each.
    const steps = within(screen.getByTestId('mcp-steps')).getAllByRole('listitem');
    expect(steps).toHaveLength(5);
    expect(steps[2]).toHaveTextContent(/choose OAuth/i);
  });

  it('says in one line what the guide is for, without the developer words', () => {
    setup();
    expect(
      screen.getByText(
        'Let ChatGPT, Claude Code and other tools look up and save the memory kept here.',
      ),
    ).toBeInTheDocument();
    const text = screen.getByRole('dialog').textContent ?? '';
    expect(text).not.toMatch(/reflection|bare origin|streamable|transport|memory_add|remembered/i);
  });

  it('names what each code block is: server address, terminal command, config file', async () => {
    setup();
    expect(screen.getByText('Server address')).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('tab', { name: /claude code/i }));
    expect(screen.getByText('Terminal command')).toBeInTheDocument();
    expect(screen.queryByText('mcp-chatgpt')).toBeNull();
    await fireEvent.click(screen.getByRole('tab', { name: /^json$/i }));
    expect(screen.getByText('Config file')).toBeInTheDocument();
    await fireEvent.click(screen.getByRole('tab', { name: /^curl$/i }));
    expect(screen.getByText('Terminal command')).toBeInTheDocument();
  });

  it('copies with the shared secondary button', () => {
    setup();
    expect(screen.getAllByRole('button', { name: /^copy$/i })[0].className).toContain(
      'btn-secondary',
    );
  });

  it('keeps the protocol notes and the two gateway settings in ONE folded "Can’t connect?"', async () => {
    setup();
    const toggle = screen.getByRole('button', { name: /can.t connect/i });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/memory\.mcp\.enabled/)).toBeNull();
    await fireEvent.click(toggle);
    expect(screen.getByText(/memory\.mcp\.enabled/)).toBeInTheDocument();
    expect(screen.getByText(/memory\.mcp\.oauth\.enabled/)).toBeInTheDocument();
    expect(screen.getByText(/no \/v1/i)).toBeInTheDocument();
  });

  it('starts on the tab it is given, and reports a tab change so the page can put it in the URL', async () => {
    const onclose = vi.fn();
    const ontabchange = vi.fn();
    render(ConnectMcpDialog, { onclose, tab: 'codex', ontabchange });
    expect(screen.getByRole('tab', { name: /codex/i })).toHaveAttribute('aria-selected', 'true');
    await fireEvent.click(screen.getByRole('tab', { name: /^curl$/i }));
    expect(ontabchange).toHaveBeenCalledWith('curl');
    expect(screen.getByRole('tab', { name: /^curl$/i })).toHaveAttribute('aria-selected', 'true');
  });

  it('registers /mcp on the BARE origin via the Claude Code tab (no /v1)', async () => {
    setup();
    await fireEvent.click(screen.getByRole('tab', { name: /claude code/i }));
    const snippet = screen.getByTestId('snippet-mcp-claude').textContent ?? '';
    expect(snippet).toContain(`claude mcp add --transport http helm-memory ${MCP_URL}`);
    expect(snippet).toContain('--header "Authorization: Bearer <your-helm-key>"');
    // The endpoint must be the bare origin + /mcp. A /v1/mcp here is the 404 footgun.
    expect(snippet).not.toContain(`${ORIGIN}/v1`);
  });

  it('renders the JSON config tab with type "http" and the bearer header', async () => {
    setup();
    await fireEvent.click(screen.getByRole('tab', { name: /^json$/i }));
    const snippet = screen.getByTestId('snippet-mcp-json').textContent ?? '';
    expect(snippet).toContain('"mcpServers"');
    expect(snippet).toContain('"type": "http"');
    expect(snippet).toContain(`"url": "${MCP_URL}"`);
    expect(snippet).toContain('"Authorization": "Bearer <your-helm-key>"');
    expect(snippet).not.toContain(`${ORIGIN}/v1`);
  });

  it('renders the Codex tab as an mcp-remote stdio bridge', async () => {
    setup();
    await fireEvent.click(screen.getByRole('tab', { name: /codex/i }));
    const snippet = screen.getByTestId('snippet-mcp-codex').textContent ?? '';
    expect(snippet).toContain('[mcp_servers.helm-memory]');
    expect(snippet).toContain('mcp-remote');
    expect(snippet).toContain(MCP_URL);
    // No space around the header colon — Codex arg parsing trips on it otherwise.
    expect(snippet).toContain('"Authorization:Bearer <your-helm-key>"');
  });

  it('renders the curl tab with a tools/list JSON-RPC probe to /mcp', async () => {
    setup();
    await fireEvent.click(screen.getByRole('tab', { name: /^curl$/i }));
    const snippet = screen.getByTestId('snippet-mcp-curl').textContent ?? '';
    expect(snippet).toContain(`curl -X POST "${MCP_URL}"`);
    expect(snippet).toContain('Authorization: Bearer <your-helm-key>');
    expect(snippet).toContain('"method":"tools/list"');
  });

  it('shows a placeholder key when no plaintext is supplied (opened from the header)', async () => {
    setup();
    await fireEvent.click(screen.getByRole('tab', { name: /claude code/i }));
    expect(screen.getByTestId('snippet-mcp-claude').textContent ?? '').toContain('<your-helm-key>');
    expect(screen.queryByTestId('connect-secret-note')).not.toBeInTheDocument();
  });

  it('injects the freshly-minted plaintext into every tab when supplied', async () => {
    const KEY = 'helm_live_FRESH_ONE_TIME';
    setup({ plaintextKey: KEY });
    await fireEvent.click(screen.getByRole('tab', { name: /claude code/i }));
    expect(screen.getByTestId('snippet-mcp-claude').textContent ?? '').toContain(KEY);
    expect(screen.getByTestId('snippet-mcp-claude').textContent ?? '').not.toContain(
      '<your-helm-key>',
    );
    await fireEvent.click(screen.getByRole('tab', { name: /^json$/i }));
    expect(screen.getByTestId('snippet-mcp-json').textContent ?? '').toContain(KEY);
    expect(screen.getByTestId('connect-secret-note')).toBeInTheDocument();
  });

  it('copies the active snippet to the clipboard and flips the button to "Copied"', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    setup();
    await fireEvent.click(screen.getByRole('tab', { name: /claude code/i }));
    const copyBtn = screen.getAllByRole('button', { name: /^copy$/i })[0];
    await fireEvent.click(copyBtn);
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0][0]).toContain(`helm-memory ${MCP_URL}`);
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: /copied/i }).length).toBeGreaterThan(0),
    );
  });

  it('is a fixed-height dialog: title and tabs, the Close button and ONE scroll area', async () => {
    setup();
    const dialog = screen.getByRole('dialog', { name: /connect via mcp/i });
    const header = within(dialog).getByTestId('modal-header');
    const body = within(dialog).getByTestId('modal-body');
    const footer = within(dialog).getByTestId('modal-footer');
    // One height for every tab, lower than the default so the ChatGPT tab (the longest, with
    // the notes closed) just fits; the opened notes scroll inside the body.
    expect(dialog.className).toMatch(/\bh-\[min\(\d+rem,calc\(100dvh-2rem\)\)\]/);
    expect(dialog.className).not.toMatch(/h-\[min\(46rem/);
    expect(header).toContainElement(screen.getByRole('tablist'));
    expect(within(footer).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(body).toContainElement(screen.getByTestId('snippet-mcp-chatgpt'));
    expect(body.className).toContain('overflow-y-auto');
    // Switching tabs, or opening the notes, never adds a second scrollbar.
    await fireEvent.click(screen.getByRole('tab', { name: /^curl$/i }));
    await fireEvent.click(screen.getByRole('button', { name: /can.t connect/i }));
    expect(
      body.querySelectorAll('.overflow-auto, .overflow-y-auto, [class*="max-h-"]'),
    ).toHaveLength(0);
  });

  it('shows the tabs by the tool name only, in the order ChatGPT, Claude Code, Codex, JSON, curl', () => {
    setup();
    const names = screen.getAllByRole('tab').map((tab) => tab.textContent?.trim());
    expect(names).toEqual(['ChatGPT', 'Claude Code', 'Codex', 'JSON', 'curl']);
  });

  it('does not falsely flip to "Copied" when the Clipboard API is unavailable', async () => {
    // Insecure context (plain HTTP) / old browser: navigator.clipboard is absent.
    // The button must NOT claim success when nothing was written.
    Object.assign(navigator, { clipboard: undefined });
    setup();
    await fireEvent.click(screen.getAllByRole('button', { name: /^copy$/i })[0]);
    expect(screen.queryByRole('button', { name: /copied/i })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /^copy$/i }).length).toBeGreaterThan(0);
  });
});
