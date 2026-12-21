import { fireEvent, render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { RequestListItem } from '$lib/api/requests.js';
import { goto } from '$app/navigation';
import { setAccountPrivacy } from '$lib/account-privacy';
import RequestsTable from './RequestsTable.svelte';

// The shared request-list table renders the full decision trail (docs/07) for all
// three callers. These cover the per-caller Key-cell branches; the /requests page's
// in-page filter behavior is covered end-to-end in routes/requests/requests.test.ts.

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

// jsdom has no layout, so the two-line card / column switch (a container query in
// helm.css) is covered by the cards-table.test.ts source checks. These tests cover
// what each cell shows and which controls it carries.

async function hoverTip(el: HTMLElement): Promise<string> {
  await userEvent.hover(el);
  const tip = await screen.findByRole('tooltip');
  const text = tip.textContent ?? '';
  await userEvent.unhover(el);
  return text;
}

describe('RequestsTable key cell', () => {
  it('masks the upstream account in the model tooltip', async () => {
    setAccountPrivacy(true);
    try {
      render(RequestsTable, { items: [item()], detailHref });
      const text = await hoverTip(screen.getByTestId('cell-model'));
      expect(text).not.toContain('claude-team-a');
      expect(text).toContain('anthropic');
    } finally {
      setAccountPrivacy(false);
    }
  });

  it('shows the upstream provider and account in the model tooltip, not in the row', async () => {
    render(RequestsTable, { items: [item()], detailHref });
    expect(screen.getByTestId('cell-model')).not.toHaveTextContent('anthropic');
    const text = await hoverTip(screen.getByTestId('cell-model'));
    expect(text).toContain('via');
    expect(text).toContain('anthropic');
    expect(text).toContain('claude-team-a');
  });

  it('renders the key as a filter LINK when given keyHref (the dashboard)', () => {
    render(RequestsTable, {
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
    render(RequestsTable, { items: [item()], detailHref, onKeyFilter });
    const cell = screen.getByTestId('key-filter');
    expect(cell.tagName).toBe('BUTTON');
    await fireEvent.click(cell);
    expect(onKeyFilter).toHaveBeenCalledWith('k_42');
  });

  it('shows the key name with the prefix muted beneath it, or the bare prefix when unnamed', () => {
    const { unmount } = render(RequestsTable, { items: [item()], detailHref });
    expect(screen.getByTestId('cell-key')).toHaveTextContent('Prod');
    expect(screen.getByTestId('cell-key')).toHaveTextContent('helm_live_ab12');
    unmount();
    render(RequestsTable, { items: [item({ key_name: null })], detailHref });
    expect(screen.getByTestId('cell-key')).toHaveTextContent('helm_live_ab12');
    expect(screen.getByTestId('cell-key')).not.toHaveTextContent('Prod');
  });

  it('drops the Key column entirely when showKey is false (the key-detail page)', () => {
    render(RequestsTable, {
      items: [item()],
      detailHref,
      keyHref: (keyId: string) => `/x?${keyId}`,
      showKey: false,
    });
    expect(screen.queryByTestId('key-filter')).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Key' })).toBeNull();
  });
});

describe('RequestsTable rows', () => {
  it('is an ARIA table whose columns follow the plan order', () => {
    render(RequestsTable, { items: [item()], detailHref, variant: 'full' });
    expect(screen.getByRole('table')).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent?.trim())).toEqual([
      'Time',
      'Result',
      'Key',
      'Model',
      'Routing',
      'Tokens',
      'Cost',
      'Duration',
      'Cache hit',
    ]);
  });

  it('opens the request when the whole row is clicked, and has a real detail link on the time', async () => {
    vi.mocked(goto).mockClear();
    render(RequestsTable, { items: [item()], detailHref });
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
    render(RequestsTable, { items: [item()], detailHref, onKeyFilter });
    await fireEvent.click(screen.getByTestId('key-filter'));
    expect(onKeyFilter).toHaveBeenCalled();
    expect(goto).not.toHaveBeenCalled();
  });

  it('puts the request id, client trace and session in a tooltip on the time cell', async () => {
    const session = { ref: 'session_abc', label: 'Support case 42', source: 'header' };
    render(RequestsTable, {
      items: [item({ session, trace_id: 'tr_77' })],
      detailHref,
      variant: 'full',
    });
    const text = await hoverTip(screen.getByTestId('request-detail-link'));
    expect(text).toContain('req_1');
    expect(text).toContain('tr_77');
    expect(text).toContain('session_abc');
  });

  it('uses request_id for row identity and navigation when client traces are duplicated', () => {
    render(RequestsTable, {
      items: [
        item({ request_id: 'req_1', trace_id: 'shared-client-trace' }),
        item({ request_id: 'req_2', trace_id: 'shared-client-trace' }),
      ],
      detailHref,
      variant: 'full',
    });
    expect(screen.getAllByTestId('request-row')).toHaveLength(2);
    expect(
      screen.getAllByTestId('request-detail-link').map((link) => link.getAttribute('href')),
    ).toEqual(['/requests/req_1', '/requests/req_2']);
  });

  it('shows the result as a dot with a short label, and the error class beneath a failure', () => {
    const { unmount } = render(RequestsTable, { items: [item()], detailHref });
    expect(screen.getByTestId('cell-result')).toHaveTextContent('ok');
    expect(within(screen.getByTestId('cell-result')).getByTestId('result-dot')).toHaveClass(
      'status-dot-success',
    );
    unmount();
    render(RequestsTable, {
      items: [item({ status: 'error', stream_outcome: 'failed', error_class: 'rate_limited' })],
      detailHref,
    });
    expect(within(screen.getByTestId('cell-result')).getByTestId('result-dot')).toHaveClass(
      'status-dot-danger',
    );
    expect(screen.getByTestId('cell-result')).toHaveTextContent(/error/i);
    expect(screen.getByTestId('cell-result')).toHaveTextContent(/rate/i);
  });

  it('shows the served model, and the requested one only when it differs', () => {
    render(RequestsTable, {
      items: [
        item({
          requested_model: 'gpt-4o',
          requested_reasoning_effort: 'low',
          final_model: 'claude-x',
        }),
      ],
      detailHref,
      variant: 'full',
    });
    const cell = screen.getByTestId('cell-model');
    expect(cell).toHaveTextContent('claude-x');
    expect(cell).toHaveTextContent('requested: gpt-4o Low');
  });

  it('does not repeat normal auto-routing requests as requested-model drift', () => {
    render(RequestsTable, {
      items: [item({ requested_model: 'auto', final_model: 'claude-x' })],
      detailHref,
      variant: 'full',
    });
    expect(screen.getByTestId('cell-model')).toHaveTextContent('claude-x');
    expect(screen.getByTestId('cell-model')).not.toHaveTextContent('requested: auto');
  });

  it('shows the lane and who decided it, without repeating the reasoning effort', () => {
    render(RequestsTable, {
      items: [item({ requested_reasoning_effort: 'low', reasoning_effort: 'xhigh' })],
      detailHref,
      variant: 'full',
    });
    const cell = screen.getByTestId('cell-routing');
    expect(cell).toHaveTextContent('premium');
    expect(within(cell).getByTestId('decided-by')).toHaveTextContent('rules');
    // The effort lives in the model line ("requested: … low") and the tooltip; a third
    // copy under the chips only made an orphan line.
    expect(screen.queryByTestId('reasoning-effort')).toBeNull();
    expect(cell).not.toHaveTextContent('Extra high');
  });

  it('keeps the reasoning effort in the routing tooltip', async () => {
    render(RequestsTable, {
      items: [item({ requested_reasoning_effort: 'low', reasoning_effort: 'xhigh' })],
      detailHref,
    });
    const text = await hoverTip(screen.getByTestId('cell-routing'));
    expect(text).toContain('Extra high');
  });

  it('puts the task and complexity of the classification in the routing tooltip', async () => {
    render(RequestsTable, { items: [item()], detailHref });
    const text = await hoverTip(screen.getByTestId('cell-routing'));
    expect(text).toContain('Coding');
  });

  it('uses distinct badges for classification fallback and execution fallback', () => {
    render(RequestsTable, {
      items: [item({ decided_by: 'fallback', fallback_count: 2 })],
      detailHref,
      variant: 'full',
    });
    const row = screen.getByTestId('request-row');
    expect(within(row).getByTestId('decided-by')).toHaveClass('badge-classifier-fallback');
    expect(within(row).getByText('exec +2')).toHaveClass('badge-fallback');
  });

  it('shows input and output tokens, with the cached share in a tooltip', async () => {
    render(RequestsTable, { items: [item()], detailHref, variant: 'recent' });
    const cell = screen.getByTestId('tokens-cell');
    expect(cell).toHaveTextContent('↑ 1.2K');
    expect(cell).toHaveTextContent('↓ 340');
    expect(cell).not.toHaveTextContent('cached');
    expect(await hoverTip(cell)).toContain('cached 800');
  });

  it('keeps unknown token usage as unknown', () => {
    render(RequestsTable, {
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
      variant: 'recent',
    });
    expect(screen.getByTestId('tokens-cell')).toHaveTextContent('—');
  });

  it('shows latency with speed beneath, and the request body size in a tooltip', async () => {
    render(RequestsTable, {
      items: [item({ latency_ms: 6911, request_body_bytes: 1_572_864 })],
      detailHref,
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
    render(RequestsTable, { items: [item()], detailHref });
    expect(await hoverTip(screen.getByTestId('cell-performance'))).toContain('—');
  });

  it('formats latency in minutes from sixty seconds', () => {
    render(RequestsTable, { items: [item({ latency_ms: 90_000 })], detailHref });
    expect(screen.getByTestId('cell-performance')).toHaveTextContent('1.5min');
  });

  it('shows a partial result and approximate cost for an estimated truncated stream', () => {
    render(RequestsTable, {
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

  it('keeps an unpriced estimated partial stream unknown instead of showing approximate zero', () => {
    render(RequestsTable, {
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
});

describe('RequestsTable row structure (v2 list)', () => {
  it('is two lines: time, result and cost on the first, model and lane on the second', () => {
    render(RequestsTable, { items: [item()], detailHref, variant: 'full' });
    const row = screen.getByTestId('request-row');
    const lines = Array.from(row.children);
    expect(lines).toHaveLength(2);
    const [first, second] = lines as HTMLElement[];
    expect(within(first!).getByTestId('request-detail-link')).toBeInTheDocument();
    expect(within(first!).getByTestId('cell-result')).toBeInTheDocument();
    expect(within(first!).getByTestId('cell-cost')).toBeInTheDocument();
    expect(within(first!).queryByTestId('cell-model')).toBeNull();
    expect(within(second!).getByTestId('cell-model')).toBeInTheDocument();
    expect(within(second!).getByTestId('cell-routing')).toBeInTheDocument();
  });

  it('shows a short request id under the time: head…tail, with no trailing ellipsis', () => {
    render(RequestsTable, {
      items: [item({ request_id: '01a29874-b469-74d1-a38e-1f0c5d2b8f3c' })],
      detailHref,
    });
    const id = screen.getByTestId('cell-short-id');
    expect(id).toHaveTextContent('01a29874…8f3c');
    expect(id.textContent?.trim().endsWith('…')).toBe(false);
    expect(id).toHaveClass('font-mono');
  });

  it('writes every cost with the same number of decimals', () => {
    render(RequestsTable, {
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

  it('shows the cache hit share of the input on very wide lists', () => {
    render(RequestsTable, { items: [item()], detailHref });
    expect(screen.getByTestId('cell-cache')).toHaveTextContent('67%');
  });

  it('leaves the cache hit empty when the input was not measured', () => {
    render(RequestsTable, {
      items: [item({ usage: { ...item().usage, input: null, cached: null } })],
      detailHref,
    });
    expect(screen.getByTestId('cell-cache')).toHaveTextContent('—');
  });
});

describe('RequestsTable variants', () => {
  it('shows an id-like Session under the model as head…tail with the full value in the title', () => {
    const label = '01a29954-6ea6-79e0-acec-…';
    const ref = '01a29954-6ea6-79e0-acec-3b1f0c9d2e44';
    const session = { ref, label, source: 'header' };
    render(RequestsTable, {
      items: [item({ session })],
      detailHref,
      onSessionFilter: vi.fn(),
      variant: 'full',
    });
    const cell = within(screen.getByTestId('cell-model')).getByTestId('cell-session');
    expect(cell).toHaveClass('font-mono');
    const button = within(cell).getByTestId('session-filter');
    expect(button).toHaveTextContent('01a29954…2e44');
    expect(button).toHaveAttribute('title', ref);
    expect(within(screen.getByTestId('cell-routing')).queryByTestId('cell-session')).toBeNull();
  });

  it('shows the whole lane name in the chip, never clipped, with the name as its title', () => {
    const lane = 'openai-codex/gpt-6.3-astra-high';
    render(RequestsTable, { items: [item({ lane })], detailHref });
    const chip = screen.getByTestId('lane-chip');
    expect(chip).toHaveTextContent(lane);
    expect(chip).toHaveAttribute('title', lane);
    expect(chip).toHaveClass('req-lane');
    expect(chip.className).not.toMatch(/truncate|max-w-\[/);
  });

  it('shows a human-written Session label under the model as it is', async () => {
    const session = { ref: 'session_abc', label: 'Support case 42', source: 'header' };
    const onSessionFilter = vi.fn();
    render(RequestsTable, {
      items: [item({ session })],
      detailHref,
      onSessionFilter,
      variant: 'full',
    });
    expect(
      within(screen.getByTestId('cell-model')).getByTestId('cell-session'),
    ).toBeInTheDocument();
    const button = screen.getByTestId('session-filter');
    expect(button.tagName).toBe('BUTTON');
    expect(button).toHaveTextContent('Support case 42');
    await fireEvent.click(button);
    expect(onSessionFilter).toHaveBeenCalledWith('session_abc');
  });

  it('makes Session its own column and a canonical link on the key-detail list', () => {
    const session = { ref: 'session_abc', label: 'Support case 42', source: 'header' };
    render(RequestsTable, {
      items: [item({ session })],
      detailHref,
      sessionHref: (ref: string) => `/requests?range=all&session_ref=${ref}`,
      variant: 'key',
    });
    expect(screen.getByRole('columnheader', { name: 'Session' })).toBeInTheDocument();
    expect(screen.getByTestId('cell-session')).toHaveTextContent('Support case 42');
    expect(screen.getByTestId('session-filter')).toHaveAttribute(
      'href',
      '/requests?range=all&session_ref=session_abc',
    );
  });

  it('does not show Session on the dashboard', () => {
    const session = { ref: 'session_abc', label: 'Support case 42', source: 'header' };
    render(RequestsTable, { items: [item({ session })], detailHref, variant: 'recent' });
    expect(screen.queryByTestId('cell-session')).toBeNull();
    expect(screen.queryByTestId('session-filter')).toBeNull();
  });

  it('keeps the metric columns on the dashboard and never adds a request-id column', () => {
    render(RequestsTable, { items: [item()], detailHref, variant: 'recent' });
    const names = screen.getAllByRole('columnheader').map((h) => h.textContent?.trim());
    expect(names).toEqual([
      'Time',
      'Result',
      'Key',
      'Model',
      'Routing',
      'Tokens',
      'Cost',
      'Duration',
      'Cache hit',
    ]);
    expect(screen.getByTestId('request-detail-link')).toHaveAttribute('href', '/requests/req_1');
  });

  it('uses the key-detail variant without repeating the already-scoped key', () => {
    render(RequestsTable, { items: [item()], detailHref, variant: 'key' });
    expect(screen.queryByRole('columnheader', { name: 'Key' })).toBeNull();
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent?.trim())).toEqual([
      'Time',
      'Result',
      'Session',
      'Model',
      'Routing',
      'Tokens',
      'Cost',
      'Duration',
      'Cache hit',
    ]);
  });
});
