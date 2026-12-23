import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import MemoryTrace from './MemoryTrace.svelte';

const labels = {
  title: 'Memory',
  modes: { off: 'Memory off', observe: 'Record only', inject: 'Record and use' },
  usedOne: '{mode} · 1 fact used, {tokens} extra tokens',
  used: '{mode} · {count} facts used, {tokens} extra tokens',
  skipped: '{mode} · Not used: {reason}',
  skippedPlain: '{mode} · Not used',
  reasons: {
    disabled: 'Memory is not turned on for this key',
    observe_only: 'Record-only mode never adds facts to a request',
    no_thread: 'Helm could not tell which conversation this was',
    suppressed: 'The request asked not to use memory this time',
  },
  threadSources: { header: 'x-thread-id request header', session_key: 'Detected automatically' },
  notRecognized: 'Not recognized',
  inbound: { stored: 'Recorded', skipped: 'Not recorded' },
  writeback: { queued: 'Queued', skipped: 'Skipped' },
  rowThread: 'How the conversation was recognized',
  rowFacts: 'Facts',
  rowUsedFacts: 'Facts used',
  factsValue: '{candidates} considered, {used} used',
  rowTokens: 'Extra input tokens',
  tokensValue: '{tokens} tokens',
  rowInbound: "This conversation's text",
  rowWriteback: 'Background tidy-up',
  rowDegraded: 'Note',
  degraded: 'Memory worked in a reduced way',
  caption: 'Using a fact does not prove the model relied on it.',
  evidenceKinds: { fact: 'Fact', message: 'Conversation', agentcrew: 'AgentCrew' },
  evidenceChip: '{kind} · {id} · version {version}',
  unavailable: 'The source expired, changed or is no longer available.',
};

const base = {
  mode: 'inject' as const,
  memory_hydrated: true,
  reflection_version: null,
  observation_count: 0,
  memory_tokens_injected: 43,
  observer_job_id: null,
  memory_writeback_status: 'queued' as const,
  degraded: false,
  thread_source: 'header',
  inbound_status: 'stored' as const,
  candidates: 4,
  facts_injected: 1,
  evidence_refs: [{ kind: 'fact' as const, id: 'd1e61531-aaaa-bbbb-cccc-000000000000', version: '1' }],
};
const formatNumber = (n: number) => n.toLocaleString('en-US');

describe('MemoryTrace', () => {
  it('summarizes a used request in one sentence, with no raw enum', () => {
    render(MemoryTrace, { memory: base, labels, formatNumber });
    const trace = screen.getByTestId('memory-trace');
    expect(trace).toHaveTextContent('Record and use · 1 fact used, 43 extra tokens');
    expect(trace.textContent).not.toMatch(/\binject\b/);
  });

  it('says why nothing was used, for every reason the gateway emits', () => {
    const cases: Array<[string, string]> = [
      ['disabled', 'Memory is not turned on for this key'],
      ['observe_only', 'Record-only mode never adds facts to a request'],
      ['no_thread', 'Helm could not tell which conversation this was'],
      ['suppressed', 'The request asked not to use memory this time'],
    ];
    for (const [reason, sentence] of cases) {
      const { unmount } = render(MemoryTrace, {
        memory: { ...base, memory_hydrated: false, mode: 'observe', skip_reason: reason },
        labels,
        formatNumber,
      });
      expect(screen.getByTestId('memory-trace'), reason).toHaveTextContent(
        `Record only · Not used: ${sentence}`,
      );
      unmount();
    }
  });

  it('falls back to the raw reason for one it does not know, and to a plain line for none', () => {
    const { unmount } = render(MemoryTrace, {
      memory: { ...base, memory_hydrated: false, skip_reason: 'brand_new' },
      labels,
      formatNumber,
    });
    expect(screen.getByTestId('memory-trace')).toHaveTextContent('Not used: brand_new');
    unmount();
    render(MemoryTrace, {
      memory: { ...base, memory_hydrated: false },
      labels,
      formatNumber,
    });
    expect(screen.getByTestId('memory-trace')).toHaveTextContent('Record and use · Not used');
  });

  it('lists the rows in words once opened, with no slash pairs or raw statuses', async () => {
    render(MemoryTrace, { memory: base, labels, formatNumber });
    await userEvent.click(screen.getByRole('button', { name: /Memory/ }));
    const trace = screen.getByTestId('memory-trace');
    expect(trace).toHaveTextContent('How the conversation was recognized');
    expect(trace).toHaveTextContent('x-thread-id request header');
    expect(trace).toHaveTextContent('4 considered, 1 used');
    expect(trace).toHaveTextContent('43 tokens');
    expect(trace).toHaveTextContent('Recorded');
    expect(trace).toHaveTextContent('Queued');
    expect(trace).toHaveTextContent('Using a fact does not prove the model relied on it.');
    expect(trace.textContent).not.toMatch(/ \/ /);
    expect(trace.textContent).not.toMatch(/\bstored\b|\bqueued\b|thread-id\b(?! request)/);
  });

  it('starts every value at one x: the rows share one label column, however long a label is', async () => {
    render(MemoryTrace, { memory: base, labels, formatNumber });
    await userEvent.click(screen.getByRole('button', { name: /Memory/ }));
    expect(screen.getByTestId('memory-trace-rows')).toHaveAttribute('data-labels', 'aligned');
  });

  it('shows evidence as short chips with the first 8 characters of the id', async () => {
    render(MemoryTrace, { memory: base, labels, formatNumber });
    await userEvent.click(screen.getByRole('button', { name: /Memory/ }));
    expect(screen.getByText('Fact · d1e61531 · version 1')).toBeInTheDocument();
  });

  it('turns the chips into buttons that read the source when the viewer can read', async () => {
    const read = vi.fn().mockResolvedValue({ text: 'The saved sentence.' });
    render(MemoryTrace, { memory: base, labels, formatNumber, read });
    await userEvent.click(screen.getByRole('button', { name: /^Memory/ }));
    const chip = within(screen.getByTestId('memory-trace')).getByRole('button', {
      name: 'Fact · d1e61531 · version 1',
    });
    expect(chip).toHaveClass('evidence-chip');
    await userEvent.click(chip);
    expect(read).toHaveBeenCalledWith(base.evidence_refs[0]);
    expect(await screen.findByText('The saved sentence.')).toBeInTheDocument();
  });

  it('says so when a source can no longer be read', async () => {
    const read = vi.fn().mockRejectedValue(new Error('gone'));
    render(MemoryTrace, { memory: base, labels, formatNumber, read });
    await userEvent.click(screen.getByRole('button', { name: /^Memory/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Fact · d1e61531 · version 1' }));
    expect(
      await screen.findByText('The source expired, changed or is no longer available.'),
    ).toBeInTheDocument();
  });

  it('lays the rows out like the other blocks of the page: a grid, no extra inset', async () => {
    render(MemoryTrace, { memory: base, labels, formatNumber });
    await userEvent.click(screen.getByRole('button', { name: /Memory/ }));
    const body = screen.getByTestId('memory-trace-body');
    expect(body.className).toContain('-mx-1');
    const grid = body.querySelector('[data-ui="fact-grid"]') as HTMLElement;
    expect(grid).toHaveAttribute('data-layout', 'grid');
  });

  it('puts the fact chips under their own label, not loose below the rows', async () => {
    render(MemoryTrace, { memory: base, labels, formatNumber });
    await userEvent.click(screen.getByRole('button', { name: /Memory/ }));
    const chips = screen.getByTestId('memory-evidence');
    const row = chips.closest('.fact-row') as HTMLElement;
    expect(row).not.toBeNull();
    expect(within(row).getByText('Facts used')).toBeInTheDocument();
  });

  it('shows only the rows that carry information for a skipped request', async () => {
    render(MemoryTrace, {
      memory: {
        ...base,
        mode: 'observe',
        memory_hydrated: false,
        skip_reason: 'observe_only',
        candidates: 0,
        facts_injected: 0,
        memory_tokens_injected: 0,
        evidence_refs: [],
      },
      labels,
      formatNumber,
    });
    await userEvent.click(screen.getByRole('button', { name: /Memory/ }));
    const trace = screen.getByTestId('memory-trace');
    expect(trace).toHaveTextContent('Record only · Not used: Record-only mode never adds facts to a request');
    expect(trace).toHaveTextContent('How the conversation was recognized');
    expect(trace).toHaveTextContent('Recorded');
    expect(trace.textContent).not.toContain('Extra input tokens');
    expect(trace.textContent).not.toContain('0 considered');
    expect(trace.textContent).not.toContain('Facts used');
    expect(trace.textContent).not.toContain('does not prove');
  });

  it('notes a reduced-quality run', async () => {
    render(MemoryTrace, { memory: { ...base, degraded: true }, labels, formatNumber });
    await userEvent.click(screen.getByRole('button', { name: /Memory/ }));
    expect(screen.getByTestId('memory-trace')).toHaveTextContent('Memory worked in a reduced way');
  });
});
