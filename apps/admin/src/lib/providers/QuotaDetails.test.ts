import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import type { OAuthQuotaSnapshot } from '$lib/api/oauth.js';
import QuotaDetails from './QuotaDetails.svelte';

// The dialog lists every quota fact as a label/value row. It uses the one shared fact
// grid, so the label column and the type scale match every other fact list. It is opened
// from a row's ⋯ menu, so it has no trigger of its own.

const quota = {
  capturedAt: Date.UTC(2026, 11, 21, 10, 0, 0),
  windows: [{ key: 'primary', usedPercent: 42, resetsAtMs: Date.UTC(2026, 11, 22, 10, 0, 0) }],
  credits: { balance: '12.5', unlimited: false },
  resetCredits: 2,
} as unknown as OAuthQuotaSnapshot;

describe('QuotaDetails', () => {
  it('shows each quota fact as a row of the shared fact grid', () => {
    render(QuotaDetails, { quota, labelOf: () => '5-hour window', onclose: () => {} });

    expect(screen.getByRole('dialog', { name: 'Quota details' })).toBeInTheDocument();
    const grid = document.querySelector('[data-ui="fact-grid"]');
    expect(grid).not.toBeNull();
    const text = grid?.textContent ?? '';
    expect(text).toContain('Quota captured at');
    expect(text).toContain('5-hour window');
    // What is LEFT, like the bar and the number in the list (42% used is 58% left).
    expect(text).toContain('58% left');
    expect(text).not.toContain('42%');
    expect(text).toContain('Credits');
    expect(text).toContain('12.5');
    expect(text).toContain('Reset credits');
  });

  it('prints times without seconds', () => {
    render(QuotaDetails, { quota, labelOf: () => 'Window', onclose: () => {} });
    const text = document.querySelector('[data-ui="fact-grid"]')?.textContent ?? '';
    expect(text).not.toMatch(/\d{1,2}:\d{2}:\d{2}/);
  });

  it('names the account in its title and keeps a fixed footer with Close', async () => {
    const onclose = vi.fn();
    render(QuotaDetails, { quota, labelOf: () => 'Window', account: 'member-01', onclose });
    const dialog = screen.getByRole('dialog', { name: 'Quota details · member-01' });
    expect(
      within(dialog).getByRole('heading', { name: 'Quota details · member-01' }),
    ).toBeVisible();
    const footer = within(dialog).getByTestId('modal-footer');
    await fireEvent.click(within(footer).getByRole('button', { name: 'Close' }));
    expect(onclose).toHaveBeenCalledOnce();
  });

  it('closes from Escape', async () => {
    const onclose = vi.fn();
    render(QuotaDetails, { quota, labelOf: () => 'Window', onclose });
    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(onclose).toHaveBeenCalled();
  });

  it('shows the monthly credit limit with the exact used amount in a tooltip', () => {
    render(QuotaDetails, {
      quota: {
        ...quota,
        individualLimit: {
          used: '87008.6848637500',
          limit: '100000',
          remainingPercent: 13,
          resetsAtMs: Date.UTC(2027, 0, 1),
        },
      } as unknown as OAuthQuotaSnapshot,
      labelOf: () => 'Window',
      label: 'Details',
      onclose: () => {},
    });
    expect(screen.getByRole('dialog', { name: 'Details' })).toBeInTheDocument();
    expect(screen.getByText('87,008.68', { exact: true })).toHaveAttribute(
      'title',
      '87008.6848637500',
    );
    expect(screen.getByText('13%')).toBeInTheDocument();
  });

  it('omits a fact that has no value', () => {
    render(QuotaDetails, {
      quota: {
        ...quota,
        credits: undefined,
        resetCredits: undefined,
      } as unknown as OAuthQuotaSnapshot,
      labelOf: () => 'Window',
      onclose: () => {},
    });
    const grid = document.querySelector('[data-ui="fact-grid"]');
    expect(grid).not.toBeNull();
    const text = grid?.textContent ?? '';
    expect(text).not.toContain('Credits');
    expect(text).not.toContain('Reset credits');
  });
});
