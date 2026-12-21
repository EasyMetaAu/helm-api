import { render, screen, within } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import AccountSelection from './AccountSelection.svelte';
import { SELECTION_LABELS } from './selection.js';

const t = (key: string, vars?: Record<string, string | number>): string =>
  key.replace(/\{(\w+)\}/g, (_, name: string) => String(vars?.[name] ?? `{${name}}`));

const candidate = (over: Record<string, unknown>) => ({
  account: 'a@example.com',
  selected: false,
  priority: 10,
  exclusion: null,
  quota_fresh: false,
  quota_pressure: null,
  expiring_value: null,
  next_reset_ms: null,
  ttft_ms: null,
  tokens_per_second: null,
  ...over,
});

function selection(candidates: Array<Record<string, unknown>>, over: Record<string, unknown> = {}) {
  return {
    strategy: 'use_expiring',
    reason: 'sticky_hit',
    captured_at_ms: 0,
    omitted_candidates: 0,
    candidates: candidates.map(candidate),
    ...over,
  } as never;
}

const base = [
  { account: 'one@example.com', exclusion: 'unsupported_model', quota_fresh: true, quota_pressure: 7 },
  { account: 'two@example.com', selected: true, quota_fresh: true, quota_pressure: 17 },
  { account: 'three@example.com', quota_fresh: true, quota_pressure: 29 },
];

describe('AccountSelection', () => {
  it('opens with one plain sentence for the reason and strategy, with no raw code', () => {
    render(AccountSelection, { selection: selection(base), t, accountLabel: (a: string) => a });
    const text = screen.getByTestId('account-selection-summary').textContent ?? '';
    expect(text).toContain(SELECTION_LABELS.reason.sticky_hit);
    expect(text).toContain(SELECTION_LABELS.strategy.use_expiring);
    expect(text).not.toMatch(/sticky_hit|use_expiring/);
  });

  it('highlights the chosen account first and mutes one that was ruled out, with its reason in words', () => {
    render(AccountSelection, { selection: selection(base), t, accountLabel: (a: string) => a });
    const chosen = screen.getByTestId('selection-chosen');
    expect(chosen).toHaveAttribute('data-tone', 'selected');
    expect(chosen).toHaveTextContent('two@example.com');
    expect(chosen).toHaveTextContent('Selected');
    const table = screen.getByTestId('account-selection-table');
    expect(within(table).getAllByRole('row')[1]).toBe(chosen);
    const muted = screen
      .getAllByTestId('selection-row')
      .find((row) => row.getAttribute('data-tone') === 'muted');
    expect(muted).toHaveTextContent('one@example.com');
    expect(muted).toHaveTextContent(SELECTION_LABELS.exclusion.unsupported_model);
    expect(muted).not.toHaveTextContent('unsupported_model');
  });

  it('draws a usage bar with the percent for each account that has a fresh reading', () => {
    render(AccountSelection, { selection: selection(base), t, accountLabel: (a: string) => a });
    const quotas = screen.getAllByTestId('selection-quota');
    expect(quotas).toHaveLength(3);
    expect(screen.getByTestId('selection-chosen')).toHaveTextContent('17%');
  });

  it('leaves out a column that nobody measured', () => {
    render(AccountSelection, {
      selection: selection([{ account: 'x', selected: true }, { account: 'y' }]),
      t,
      accountLabel: (a: string) => a,
    });
    const headers = screen.getAllByRole('columnheader').map((th) => th.textContent?.trim());
    expect(headers).toEqual(['Account', 'Result']);
  });

  it('shows the first-output column only when some account has a time', () => {
    render(AccountSelection, {
      selection: selection([{ account: 'x', selected: true, ttft_ms: 2300 }, { account: 'y' }]),
      t,
      accountLabel: (a: string) => a,
    });
    expect(screen.getAllByRole('columnheader').map((th) => th.textContent?.trim())).toContain(
      'First output',
    );
    expect(screen.getByTestId('selection-chosen')).toHaveTextContent('2300 ms');
  });

  it('says how many candidates were left out of the record', () => {
    render(AccountSelection, {
      selection: selection(base, { omitted_candidates: 4 }),
      t,
      accountLabel: (a: string) => a,
    });
    expect(screen.getByText(/4\s+additional candidates omitted/)).toBeInTheDocument();
  });

  it('keeps a table of three columns or fewer compact and left-aligned: the account sizes to its content', () => {
    // no quota, no first-output time: Account | Result only
    render(AccountSelection, {
      selection: selection([{ account: 'one@example.com', selected: true }]),
      t,
      accountLabel: (a: string) => a,
    });
    const frame = screen.getByTestId('account-selection-table');
    expect(frame.parentElement).toHaveClass('max-w-3xl');
    const account = within(frame).getByRole('columnheader', { name: 'Account' });
    expect(account.className).toContain('table-mode:w-px');
    expect(within(frame).getByRole('columnheader', { name: 'Result' }).className).not.toContain(
      'table-mode:w-px',
    );
  });

  it('lets a four-column table use the full width', () => {
    render(AccountSelection, {
      selection: selection(
        [
          { account: 'one@example.com', selected: true, quota_fresh: true, quota_pressure: 7, ttft_ms: 900 },
          { account: 'two@example.com', quota_fresh: true, quota_pressure: 9, ttft_ms: 1200 },
        ],
      ),
      t,
      accountLabel: (a: string) => a,
    });
    const frame = screen.getByTestId('account-selection-table');
    expect(frame.parentElement).not.toHaveClass('max-w-3xl');
    expect(within(frame).getAllByRole('columnheader')).toHaveLength(4);
  });
});
