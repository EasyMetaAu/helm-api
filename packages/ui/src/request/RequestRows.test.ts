import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import RequestRowsHarness from '../test/RequestRowsHarness.svelte';
import {
  cacheHitPercent,
  costText,
  isNotServed,
  isPartial,
  type RequestRowData,
  sessionTitle,
  visibleRequestedModel,
} from './rows';

function row(overrides: Partial<RequestRowData> = {}): RequestRowData {
  return {
    id: 'req_0123456789',
    ts: 1000,
    traceId: 'trace_1',
    status: 'ok',
    streamOutcome: 'completed',
    errorClass: null,
    fallbackCount: 0,
    who: { name: 'Codex', icon: 'codex', clientKind: 'codex' },
    keyId: null,
    servedProvider: 'openai-codex',
    servedModel: 'openai-codex/gpt-6.3-astra',
    accountLabel: null,
    requestedModel: 'gpt-astra',
    requestedReasoningEffort: null,
    session: {
      ref: '01a29eaa-50fd-7153-9d43-55ae7f97e42c',
      label: '01a29eaa-50fd-7153-9d43-55ae7f97e42c',
    },
    lane: 'gpt-astra',
    decidedBy: 'default',
    taskType: 'chat',
    complexity: 'high',
    reasoningEffort: null,
    usage: {
      input: 1200,
      output: 340,
      cached: 800,
      cacheCreation: null,
      nonCached: 400,
      estimated: false,
    },
    costUsd: 0.0123,
    costEstimated: false,
    apiEquivalent: false,
    latencyMs: 460,
    tps: 200,
    requestBodyBytes: null,
    ...overrides,
  };
}

describe('request row rules', () => {
  it('knows a partial stream from a plain failure', () => {
    expect(isPartial('incomplete')).toBe(true);
    expect(isPartial('client_aborted')).toBe(true);
    expect(isPartial('completed')).toBe(false);
    expect(isNotServed({ status: 'error', streamOutcome: null })).toBe(true);
    expect(isNotServed({ status: 'error', streamOutcome: 'truncated' })).toBe(false);
    expect(isNotServed({ status: 'ok', streamOutcome: 'completed' })).toBe(false);
  });

  it('shows the requested model only when it tells something', () => {
    expect(
      visibleRequestedModel({ requestedModel: 'auto', servedModel: 'x', status: 'ok' }),
    ).toBeNull();
    expect(
      visibleRequestedModel({ requestedModel: 'x', servedModel: 'x', status: 'ok' }),
    ).toBeNull();
    expect(visibleRequestedModel({ requestedModel: 'x', servedModel: 'x', status: 'error' })).toBe(
      'x',
    );
    expect(
      visibleRequestedModel({ requestedModel: 'gpt', servedModel: 'claude', status: 'ok' }),
    ).toBe('gpt');
  });

  it('computes the cache share, the session title and the estimate marker', () => {
    expect(cacheHitPercent({ input: 1000, cached: 990 })).toBe('99%');
    expect(cacheHitPercent({ input: null, cached: 1 })).toBe('—');
    expect(cacheHitPercent({ input: 10, cached: 20 })).toBe('100%');
    expect(sessionTitle({ ref: 'abc', label: 'Support case 42' })).toBe('Support case 42');
    expect(sessionTitle({ ref: 'abc-full', label: 'abc' })).toBe('abc-full');
    expect(costText({ costUsd: 1, costEstimated: true }, (n) => `$${n}`)).toBe('≈$1');
    expect(costText({ costUsd: null, costEstimated: true }, () => '—')).toBe('—');
  });
});

describe('RequestRows', () => {
  it('draws one row per request with the columns of the admin row', () => {
    render(RequestRowsHarness, { rows: [row()], detailed: true });
    const r = screen.getByTestId('request-row');
    expect(within(r).getByTestId('request-detail-link')).toHaveAttribute(
      'href',
      '/requests/req_0123456789',
    );
    expect(within(r).getByTestId('request-who')).toHaveTextContent('Codex');
    expect(within(r).getByTestId('cell-model')).toHaveTextContent('openai-codex/gpt-6.3-astra');
    expect(within(r).getByTestId('lane-chip')).toHaveTextContent('gpt-astra');
    expect(within(r).getByTestId('decided-by')).toHaveTextContent('default');
    expect(within(r).getByTestId('tokens-cell')).toHaveTextContent('↑ 1200');
    expect(within(r).getByTestId('cell-cost')).toHaveTextContent('$0.0123');
    expect(within(r).getByTestId('cell-performance')).toHaveTextContent('460ms');
    expect(within(r).getByTestId('cell-cache')).toHaveTextContent('67%');
  });

  it('draws no one and no arrow for a row without a who (an unknown client)', () => {
    const { container } = render(RequestRowsHarness, { rows: [row({ who: null })] });
    expect(screen.queryByTestId('request-who')).not.toBeInTheDocument();
    expect(container.querySelector('.recent-arrow')).toBeNull();
  });

  it('never shows the session line when showSession is off, and shows it otherwise', () => {
    const view = render(RequestRowsHarness, { rows: [row()], detailed: true, showSession: false });
    expect(screen.queryByTestId('cell-session')).not.toBeInTheDocument();
    view.unmount();
    render(RequestRowsHarness, { rows: [row()], detailed: true });
    expect(screen.getByTestId('cell-session')).toBeInTheDocument();
  });

  it('drops who on a page scoped to one key', () => {
    render(RequestRowsHarness, { rows: [row()], showKey: false });
    expect(screen.queryByTestId('request-who')).not.toBeInTheDocument();
  });

  it('opens the request from a click anywhere on the row but not from its own link', async () => {
    const user = userEvent.setup();
    const onopen = vi.fn();
    render(RequestRowsHarness, { rows: [row()], onopen });
    await user.click(screen.getByTestId('cell-cost'));
    expect(onopen).toHaveBeenCalledWith('req_0123456789');
    onopen.mockClear();
    await user.click(screen.getByTestId('request-detail-link'));
    expect(onopen).not.toHaveBeenCalled();
  });

  it('marks a failed request with its reason and a partial stream with its outcome', () => {
    render(RequestRowsHarness, {
      rows: [
        row({
          id: 'a',
          status: 'error',
          streamOutcome: null,
          errorClass: 'timeout',
          servedModel: null,
        }),
        row({ id: 'b', status: 'error', streamOutcome: 'client_aborted' }),
      ],
    });
    const [failed, partial] = screen.getAllByTestId('request-row');
    expect(within(failed as HTMLElement).getByTestId('result-dot')).toHaveTextContent('error');
    expect(within(failed as HTMLElement).getByTestId('cell-result')).toHaveTextContent('timeout');
    expect(failed).toHaveTextContent('not served');
    expect(within(partial as HTMLElement).getByTestId('result-dot')).toHaveTextContent('partial');
    expect(within(partial as HTMLElement).getByTestId('cell-result')).toHaveTextContent(
      'client aborted',
    );
  });
});
