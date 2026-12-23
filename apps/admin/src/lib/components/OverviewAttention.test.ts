import { render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import type { AttentionSummary } from '$lib/overview-attention.js';
import OverviewAttention from './OverviewAttention.svelte';

const calm: AttentionSummary = { items: [], healthyAccounts: 4, errorRatePct: 0.5, calm: true };
const busy: AttentionSummary = {
  items: [
    { kind: 'accounts', count: 5, tone: 'warning', href: '/providers?status=attention' },
    { kind: 'errors', count: 901, ratePct: 1.8, tone: 'warning', href: '/requests?status=error' },
  ],
  healthyAccounts: 20,
  errorRatePct: 1.8,
  calm: false,
};

describe('overview attention line', () => {
  it('draws nothing while the reads are in flight (no summary)', () => {
    const { container } = render(OverviewAttention, { summary: null });
    expect(container.textContent?.trim()).toBe('');
    expect(container.querySelector('[data-testid^="attention"]')).toBeNull();
  });

  it('draws nothing when there is neither an alert nor a calm verdict to report', () => {
    const { container } = render(OverviewAttention, {
      summary: { items: [], healthyAccounts: null, errorRatePct: null, calm: false },
    });
    expect(container.textContent?.trim()).toBe('');
    expect(screen.queryByTestId('attention-strip')).toBeNull();
  });

  it('never prints "0 accounts normal"', () => {
    render(OverviewAttention, {
      summary: { items: [], healthyAccounts: 0, errorRatePct: 0.5, calm: true },
    });
    const line = screen.getByTestId('attention-calm');
    expect(line).toHaveTextContent('All good');
    expect(line).not.toHaveTextContent('accounts normal');
  });

  it('uses the singular for a count of one', () => {
    render(OverviewAttention, {
      summary: {
        items: [
          { kind: 'accounts', count: 1, tone: 'warning', href: '/providers?status=attention' },
          {
            kind: 'errors',
            count: 1,
            ratePct: 0.1,
            tone: 'warning',
            href: '/requests?status=error',
          },
          { kind: 'keys', count: 1, tone: 'danger', href: '/keys' },
        ],
        healthyAccounts: 3,
        errorRatePct: 0.1,
        calm: false,
      } as AttentionSummary,
    });
    expect(screen.getByTestId('attention-accounts')).toHaveTextContent('1 account needs attention');
    expect(screen.getByTestId('attention-errors')).toHaveTextContent('1 error (0.1%)');
    expect(screen.getByTestId('attention-keys')).toHaveTextContent('1 key over budget');
  });

  it('shows each alert as a plain text link with a status dot and keeps where it goes', () => {
    render(OverviewAttention, { summary: busy });
    const accounts = screen.getByTestId('attention-accounts');
    const errors = screen.getByTestId('attention-errors');
    expect(accounts.getAttribute('href')).toContain('/providers?status=attention');
    expect(errors.getAttribute('href')).toContain('status=error');
    expect(accounts).toHaveTextContent('5 accounts need attention');
    expect(errors).toHaveTextContent('901 errors (1.8%)');
    for (const link of [accounts, errors]) {
      expect(link.querySelector('[data-ui=status-dot]')).not.toBeNull();
      // a link, not a chip: no border, no fill
      expect(link.className).not.toMatch(/\bborder\b|bg-warning-soft|bg-danger-soft|rounded-lg/);
    }
  });

  it('shows a danger alert in the danger text colour', () => {
    render(OverviewAttention, {
      summary: {
        ...busy,
        items: [
          { kind: 'errors', count: 90, ratePct: 9, tone: 'danger', href: '/requests?status=error' },
        ],
      },
    });
    expect(screen.getByTestId('attention-errors').className).toContain('text-danger-fg');
  });

  it('keeps one quiet line when all is well', () => {
    render(OverviewAttention, { summary: calm });
    expect(screen.getByTestId('attention-calm')).toHaveTextContent('All good');
    expect(screen.queryByTestId('attention-strip')).toBeNull();
  });
});
