import { fireEvent, render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { RequestListItem } from '$lib/api/requests.js';
import { goto } from '$app/navigation';
import { setAccountPrivacy } from '$lib/account-privacy';
import RecentRequests from './RecentRequests.svelte';

// The v3 request rows serve the overview (compact), the /requests list and the key page
// (`detailed`). These cover what a row shows and which controls it carries; the two-line /
// one-line switch is a container query (see cards-table.test.ts for the CSS contract).

function item(overrides: Partial<RequestListItem> = {}): RequestListItem {
  return {
    request_id: 'req_1',
    trace_id: 'tr_1',
    ts: '2026-05-31T10:00:00Z',
    key_id: 'k_42',
    key_prefix: 'helm_live_ab12',
    key_name: 'Prod',
    session: null,
    requested_model: 'gpt-4o',
    requested_reasoning_effort: null,
    reasoning_effort: null,
    task_type: 'coding',
    complexity: 'high',
    decided_by: 'rules',
    lane: 'premium',
    served_provider: 'anthropic',
    serving_account: { provider_id: 'anthropic', account: 'claude-team-a' },
    final_model: 'claude-x',
    fallback_count: 1,
    status: 'ok',
    stream_outcome: 'completed',
    latency_ms: 460,
    cost_usd: 0.0123,
    request_body_bytes: null,
    usage: {
      measurement: 'reported',
      input: 1200,
      output: 340,
      cached: 800,
      cacheCreation: 64,
      nonCached: 400,
      total: 1540,
    },
    tps: 200,
    ...overrides,
  };
}

const detailHref = (id: string) => `/requests/${id}`;

async function hoverTip(el: HTMLElement): Promise<string> {
  await userEvent.hover(el);
  const tip = await screen.findByRole('tooltip');
  const text = tip.textContent ?? '';
  await userEvent.unhover(el);
  return text;
}

describe('RecentRequests: who sent it', () => {
  it('draws the recorded client, not the key name, when the backend knows it', () => {
    render(RecentRequests, {
      items: [item({ key_name: 'ci-bot', client_kind: 'claude_code' })],
      detailHref,
    });
    const who = screen.getByTestId('request-who');
    expect(who).toHaveAttribute('data-client-kind', 'claude_code');
    expect(who.querySelector('[data-ui="brand-icon"]')).not.toHaveAttribute('data-fallback');
    // The text is still the key (what the operator named); the logo is the client.
    expect(who).toHaveTextContent('ci-bot');
  });

  it('falls back to the key name for a row recorded before client_kind', () => {
    render(RecentRequests, {
      items: [item({ key_name: 'Claude Code', client_kind: 'unknown' })],
      detailHref,
    });
    const who = screen.getByTestId('request-who');
    expect(who.querySelector('[data-ui="brand-icon"]')).not.toHaveAttribute('data-fallback');
    const old = render(RecentRequests, { items: [item({ key_name: 'ci-bot' })], detailHref });
    expect(
      within(old.container).getByTestId('request-who').querySelector('[data-ui="brand-icon"]'),
    ).toHaveAttribute('data-fallback', 'true');
  });
});

describe('RecentRequests: narrow rows keep the client readable without its name', () => {
  it('puts the key name in the client tooltip and keeps it in the text for screen readers', () => {
    render(RecentRequests, {
      items: [item({ key_name: 'ci-bot', client_kind: 'codex' })],
      detailHref,
    });
    const who = screen.getByTestId('request-who');
    expect(who).toHaveAttribute('title', 'ci-bot');
    expect(who).toHaveTextContent('ci-bot');
  });

  it('labels the status dot with its word, for the width where the word is not drawn', () => {
    render(RecentRequests, {
      items: [item({ status: 'error', error_class: 'upstream_error' })],
      detailHref,
    });
    expect(screen.getByTestId('result-dot')).toHaveAttribute('title', 'error');
  });
});

describe('RecentRequests: key cell', () => {
  it('masks the upstream account in the model tooltip', async () => {
    setAccountPrivacy(true);
    try {
      render(RecentRequests, { items: [item()], detailHref });
      const text = await hoverTip(screen.getByTestId('cell-model'));
      expect(text).not.toContain('claude-team-a');
      expect(text).toContain('anthropic');
    } finally {
      setAccountPrivacy(false);
    }
  });

  it('shows the upstream provider and account in the tooltip, not as text of the row', async () => {
    render(RecentRequests, { items: [item()], detailHref });
    expect(screen.getByTestId('cell-model')).not.toHaveTextContent('anthropic');
    const text = await hoverTip(screen.getByTestId('cell-model'));
    expect(text).toContain('via');
    expect(text).toContain('anthropic');
    expect(text).toContain('claude-team-a');
  });

  it('renders the key as a filter LINK when given keyHref (the overview)', () => {
    render(RecentRequests, {
      items: [item()],
      detailHref,
      keyHref: (keyId: string) => `/requests?key_id=${keyId}&range=all`,
    });
    const cell = screen.getByTestId('key-filter');
    expect(cell.tagName).toBe('A');
    expect(cell).toHaveAttribute('href', '/requests?key_id=k_42&range=all');
  });

  it('renders the key as a filter BUTTON when given onKeyFilter (the /requests list)', async () => {
    const onKeyFilter = vi.fn();
    render(RecentRequests, { items: [item()], detailHref, onKeyFilter });
    const cell = screen.getByTestId('key-filter');
    expect(cell.tagName).toBe('BUTTON');
    await fireEvent.click(cell);
    expect(onKeyFilter).toHaveBeenCalledWith('k_42');
  });

  it('shows the key name, or the bare prefix when the key is unnamed', () => {
    const { unmount } = render(RecentRequests, { items: [item()], detailHref });
    expect(screen.getByTestId('request-who')).toHaveTextContent('Prod');
    unmount();
    render(RecentRequests, { items: [item({ key_name: null })], detailHref });
    expect(screen.getByTestId('request-who')).toHaveTextContent('helm_live_ab12');
    expect(screen.getByTestId('request-who')).not.toHaveTextContent('Prod');
  });

  it('drops the key entirely when showKey is false (the key page)', () => {
    render(RecentRequests, {
      items: [item()],
      detailHref,
      keyHref: (keyId: string) => `/x?${keyId}`,
      showKey: false,
    });
    expect(screen.queryByTestId('key-filter')).toBeNull();
    expect(screen.queryByTestId('request-who')).toBeNull();
    expect(screen.getByTestId('cell-model')).toHaveTextContent('claude-x');
  });
});

describe('RecentRequests: rows', () => {
  it('is an ARIA table of rows', () => {
    render(RecentRequests, { items: [item()], detailHref });
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(1);
  });

  it('opens the request when the whole row is clicked, and has a real detail link on the time', async () => {
    vi.mocked(goto).mockClear();
    render(RecentRequests, { items: [item()], detailHref });
    const row = screen.getByTestId('request-row');
    await fireEvent.click(row);
    expect(goto).toHaveBeenCalledWith('/requests/req_1');
    expect(within(row).getByTestId('request-detail-link')).toHaveAttribute(
      'href',
      '/requests/req_1',
    );
  });

  it('does not open the request when an inner control is clicked', async () => {
    vi.mocked(goto).mockClear();
    const onKeyFilter = vi.fn();
    render(RecentRequests, { items: [item()], detailHref, onKeyFilter });
    await fireEvent.click(screen.getByTestId('key-filter'));
    expect(onKeyFilter).toHaveBeenCalled();
    expect(goto).not.toHaveBeenCalled();
  });

  it('puts the request id, client trace and session in a tooltip on the time', async () => {
    const session = { ref: 'session_abc', label: 'Support case 42', source: 'header' };
    render(RecentRequests, { items: [item({ session, trace_id: 'tr_77' })], detailHref });
    const text = await hoverTip(screen.getByTestId('request-detail-link'));
    expect(text).toContain('req_1');
    expect(text).toContain('tr_77');
    expect(text).toContain('session_abc');
  });

  it('uses request_id for row identity and navigation when client traces are duplicated', () => {
    render(RecentRequests, {
      items: [
        item({ request_id: 'req_1', trace_id: 'shared-client-trace' }),
        item({ request_id: 'req_2', trace_id: 'shared-client-trace' }),
      ],
      detailHref,
    });
    expect(screen.getAllByTestId('request-row')).toHaveLength(2);
    expect(
      screen.getAllByTestId('request-detail-link').map((link) => link.getAttribute('href')),
    ).toEqual(['/requests/req_1', '/requests/req_2']);
  });

  it('shows a short request id under the time: head…tail, with no trailing ellipsis', () => {
    render(RecentRequests, {
      items: [item({ request_id: '01a29874-b469-74d1-a38e-1f0c5d2b8f3c' })],
      detailHref,
    });
    const id = screen.getByTestId('cell-short-id');
    expect(id).toHaveTextContent('01a29874…8f3c');
    expect(id.textContent?.trim().endsWith('…')).toBe(false);
    expect(id).toHaveClass('font-mono');
  });

  it('shows the result as a dot with a short label, and the error class beneath a failure', () => {
    const { unmount } = render(RecentRequests, { items: [item()], detailHref });
    expect(screen.getByTestId('cell-result')).toHaveTextContent('ok');
    expect(within(screen.getByTestId('cell-result')).getByTestId('result-dot')).toHaveClass(
      'status-dot-success',
    );
    unmount();
    render(RecentRequests, {
      items: [item({ status: 'error', stream_outcome: 'failed', error_class: 'rate_limited' })],
      detailHref,
    });
    expect(within(screen.getByTestId('cell-result')).getByTestId('result-dot')).toHaveClass(
      'status-dot-danger',
    );
    expect(screen.getByTestId('cell-result')).toHaveTextContent(/error/i);
    expect(screen.getByTestId('cell-result')).toHaveTextContent(/rate/i);
  });

  it('says "not served" instead of a model for a failed request', () => {
    render(RecentRequests, {
      items: [item({ status: 'error', stream_outcome: 'failed', final_model: null })],
      detailHref,
    });
    expect(screen.getByTestId('cell-model')).toHaveTextContent('not served');
  });

  it('writes every cost with the same number of decimals', () => {
    render(RecentRequests, {
      items: [
        item({ request_id: 'a', cost_usd: 0.058 }),
        item({ request_id: 'b', cost_usd: 0.0859 }),
        item({ request_id: 'c', cost_usd: 0.0047 }),
      ],
      detailHref,
    });
    expect(screen.getAllByTestId('cell-cost').map((c) => c.textContent?.trim())).toEqual([
      '$0.0580',
      '$0.0859',
      '$0.0047',
    ]);
  });

  it('shows input and output tokens, with the cached share in a tooltip', async () => {
    render(RecentRequests, { items: [item()], detailHref });
    const cell = screen.getByTestId('tokens-cell');
    expect(cell).toHaveTextContent('↑ 1.2K');
    expect(cell).toHaveTextContent('↓ 340');
    expect(cell).not.toHaveTextContent('cached');
    expect(await hoverTip(cell)).toContain('cached 800');
  });

  it('keeps unknown token usage as unknown', () => {
    render(RecentRequests, {
      items: [
        item({
          usage: {
            measurement: 'unknown',
            input: null,
            output: null,
            cached: null,
            cacheCreation: null,
            nonCached: null,
            total: null,
          },
        }),
      ],
      detailHref,
    });
    expect(screen.getByTestId('tokens-cell')).toHaveTextContent('—');
  });

  it('formats latency in minutes from sixty seconds', () => {
    render(RecentRequests, { items: [item({ latency_ms: 90_000 })], detailHref });
    expect(screen.getByTestId('cell-performance')).toHaveTextContent('1.5min');
  });

  it('shows a partial result and approximate cost for an estimated truncated stream', () => {
    render(RecentRequests, {
      items: [
        item({
          status: 'error',
          stream_outcome: 'truncated',
          usage: { ...item().usage, measurement: 'estimated_partial' },
        }),
      ],
      detailHref,
    });
    expect(screen.getByTestId('cell-result')).toHaveTextContent(/partial/i);
    expect(screen.getByTestId('cell-cost')).toHaveTextContent('≈$0.0123');
    expect(screen.getByTestId('usage-measurement')).toHaveTextContent(/estimated/i);
  });

  it('keeps an unpriced estimated partial stream unknown instead of approximate zero', () => {
    render(RecentRequests, {
      items: [
        item({
          status: 'error',
          stream_outcome: 'client_aborted',
          cost_usd: null,
          usage: { ...item().usage, measurement: 'estimated_partial' },
        }),
      ],
      detailHref,
    });
    expect(screen.getByTestId('tokens-cell')).toHaveTextContent('1.2K');
    expect(screen.getByTestId('cell-cost')).toHaveTextContent('—');
    expect(screen.getByTestId('cell-cost')).not.toHaveTextContent('≈$0');
  });

  it('keeps the lane chip on one line, with the whole name as its title', () => {
    const lane = 'openai-codex/gpt-6.3-astra-high';
    render(RecentRequests, { items: [item({ lane })], detailHref });
    const chip = screen.getByTestId('lane-chip');
    expect(chip).toHaveTextContent(lane);
    expect(chip).toHaveAttribute('title', lane);
    // `.recent-chip` is nowrap + ellipsis (helm.css); the wrapping `.req-lane` is for the table.
    expect(chip).toHaveClass('recent-chip');
    expect(chip).not.toHaveClass('req-lane');
  });

  it('draws the key name monogram for a client of kind other, and the neutral glyph with no name', () => {
    const { unmount } = render(RecentRequests, {
      items: [item({ client_kind: 'other', key_name: 'Lukin' })],
      detailHref,
    });
    const icon = screen.getByTestId('request-who').querySelector('[data-ui="brand-icon"]');
    expect(icon).toHaveTextContent('L');
    expect(icon?.textContent).not.toContain('?');
    unmount();
    render(RecentRequests, {
      items: [item({ client_kind: 'unknown', key_name: null, key_prefix: '' })],
      detailHref,
    });
    const bare = screen.getByTestId('request-who').querySelector('[data-ui="brand-icon"]');
    expect(bare?.textContent).not.toContain('?');
  });
});

describe('RecentRequests: the compact row (overview)', () => {
  it('leaves the list-only facts out', () => {
    const session = { ref: 'session_abc', label: 'Support case 42', source: 'header' };
    render(RecentRequests, {
      items: [item({ session, requested_model: 'gpt-4o' })],
      detailHref,
    });
    expect(screen.queryByTestId('decided-by')).toBeNull();
    expect(screen.queryByTestId('cell-session')).toBeNull();
    expect(screen.queryByTestId('cell-tps')).toBeNull();
    expect(screen.queryByTestId('cell-cache')).toBeNull();
    expect(screen.getByTestId('cell-model')).not.toHaveTextContent('requested');
  });
});

describe('RecentRequests: the detailed row (list and key page)', () => {
  it('shows the lane and who decided it, with distinct badges for the two fallbacks', () => {
    render(RecentRequests, {
      items: [item({ decided_by: 'fallback', fallback_count: 2 })],
      detailHref,
      detailed: true,
    });
    const row = screen.getByTestId('request-row');
    const cell = screen.getByTestId('cell-routing');
    expect(cell).toHaveTextContent('premium');
    expect(within(row).getByTestId('decided-by')).toHaveClass('badge-classifier-fallback');
    expect(within(row).getByText('exec +2')).toHaveClass('text-warning-fg');
  });

  it('keeps the reasoning effort and the task in the routing tooltip', async () => {
    render(RecentRequests, {
      items: [item({ requested_reasoning_effort: 'low', reasoning_effort: 'xhigh' })],
      detailHref,
      detailed: true,
    });
    const text = await hoverTip(screen.getByTestId('cell-routing'));
    expect(text).toContain('Extra high');
    expect(text).toContain('Coding');
  });

  it('shows the served model, and the requested one only when it differs', () => {
    render(RecentRequests, {
      items: [
        item({
          requested_model: 'gpt-4o',
          requested_reasoning_effort: 'low',
          final_model: 'claude-x',
        }),
      ],
      detailHref,
      detailed: true,
    });
    const cell = screen.getByTestId('cell-model');
    expect(cell).toHaveTextContent('claude-x');
    expect(cell).toHaveTextContent('requested: gpt-4o Low');
  });

  it('does not repeat normal auto-routing requests as requested-model drift', () => {
    render(RecentRequests, {
      items: [item({ requested_model: 'auto', final_model: 'claude-x' })],
      detailHref,
      detailed: true,
    });
    expect(screen.getByTestId('cell-model')).not.toHaveTextContent('requested: auto');
  });

  it('shows latency with speed beneath, and the request body size in a tooltip', async () => {
    render(RecentRequests, {
      items: [item({ latency_ms: 6911, request_body_bytes: 1_572_864 })],
      detailHref,
      detailed: true,
    });
    const cell = screen.getByTestId('cell-performance');
    expect(cell).toHaveTextContent('6.9s');
    expect(screen.getByTestId('cell-tps')).toHaveTextContent('200');
    expect(cell).not.toHaveTextContent('MB');
    const text = await hoverTip(cell);
    expect(text).toContain('Request body');
    expect(text).toContain('1.5 MB');
  });

  it('leaves the body size unknown in the tooltip for a legacy row', async () => {
    render(RecentRequests, { items: [item()], detailHref, detailed: true });
    expect(await hoverTip(screen.getByTestId('cell-performance'))).toContain('—');
  });

  it('shows the cache hit share of the input, or a dash when the input was not measured', () => {
    const { unmount } = render(RecentRequests, {
      items: [item()],
      detailHref,
      detailed: true,
    });
    expect(screen.getByTestId('cell-cache')).toHaveTextContent('67%');
    unmount();
    render(RecentRequests, {
      items: [item({ usage: { ...item().usage, input: null, cached: null } })],
      detailHref,
      detailed: true,
    });
    expect(screen.getByTestId('cell-cache')).toHaveTextContent('—');
  });

  it('says an estimate is API-equivalent when a subscription served it', () => {
    render(RecentRequests, {
      items: [item({ usage: { ...item().usage, measurement: 'estimated_partial' } })],
      detailHref,
      detailed: true,
    });
    expect(screen.getByTestId('cell-cost')).toHaveTextContent('API-equivalent');
  });

  it('shows an id-like Session under the route as head…tail with the full value in the title', () => {
    const label = '01a29954-6ea6-79e0-acec-…';
    const ref = '01a29954-6ea6-79e0-acec-3b1f0c9d2e44';
    render(RecentRequests, {
      items: [item({ session: { ref, label, source: 'header' } })],
      detailHref,
      onSessionFilter: vi.fn(),
      detailed: true,
    });
    const cell = within(screen.getByTestId('cell-model')).getByTestId('cell-session');
    expect(cell).toHaveClass('font-mono');
    const button = within(cell).getByTestId('session-filter');
    expect(button).toHaveTextContent('01a29954…2e44');
    expect(button).toHaveAttribute('title', ref);
  });

  it('shows a human-written Session label as it is, as a filter button', async () => {
    const session = { ref: 'session_abc', label: 'Support case 42', source: 'header' };
    const onSessionFilter = vi.fn();
    render(RecentRequests, {
      items: [item({ session })],
      detailHref,
      onSessionFilter,
      detailed: true,
    });
    const button = screen.getByTestId('session-filter');
    expect(button.tagName).toBe('BUTTON');
    expect(button).toHaveTextContent('Support case 42');
    await fireEvent.click(button);
    expect(onSessionFilter).toHaveBeenCalledWith('session_abc');
  });

  it('links the Session to the canonical list when given sessionHref (the key page)', () => {
    const session = { ref: 'session_abc', label: 'Support case 42', source: 'header' };
    render(RecentRequests, {
      items: [item({ session })],
      detailHref,
      sessionHref: (ref: string) => `/requests?range=all&session_ref=${ref}`,
      showKey: false,
      detailed: true,
    });
    expect(screen.getByTestId('cell-session')).toHaveTextContent('Support case 42');
    expect(screen.getByTestId('session-filter')).toHaveAttribute(
      'href',
      '/requests?range=all&session_ref=session_abc',
    );
  });
});
