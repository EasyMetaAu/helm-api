import { render, screen, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import StatStripHarness from './test/StatStripHarness.svelte';

afterEach(() => vi.restoreAllMocks());

const three = [
  { key: 'req', label: 'Requests', value: '48.8K', hint: 'in 1.2K out 3K', testid: 'stat-req' },
  {
    key: 'ok',
    label: 'Success',
    value: '98',
    unit: '%',
    delta: { text: '2%', trend: 'up' as const },
  },
  {
    key: 'err',
    label: 'Errors',
    value: '901',
    tone: 'danger' as const,
    href: '/requests?status=error',
  },
];

describe('StatStrip', () => {
  it('is one flat band: data-ui=stat-strip, label above value in a description list', () => {
    render(StatStripHarness, { items: three });
    const strip = screen.getByTestId('strip-under-test');
    expect(strip).toHaveAttribute('data-ui', 'stat-strip');
    expect(strip.tagName).toBe('DL');
    const stat = screen.getByTestId('stat-req');
    const label = within(stat).getByText('Requests');
    const value = within(stat).getByText('48.8K');
    expect(label.tagName).toBe('DT');
    expect(value.closest('dd')).not.toBeNull();
    // label comes first in the DOM
    expect(label.compareDocumentPosition(value) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the 28px tabular value, unit, hint and delta', () => {
    render(StatStripHarness, { items: three });
    expect(screen.getByText('48.8K')).toHaveClass('stat-value');
    expect(screen.getByText('%')).toBeInTheDocument();
    expect(screen.getByText('in 1.2K out 3K')).toBeInTheDocument();
    const delta = screen.getByText('2%');
    expect(delta).toHaveAttribute('data-trend', 'up');
  });

  it('links a stat that has an href and tints only warn/danger values', () => {
    render(StatStripHarness, { items: three });
    const link = screen.getByRole('link', { name: /901/ });
    expect(link).toHaveAttribute('href', '/requests?status=error');
    expect(screen.getByText('901').closest('[data-tone]')).toHaveAttribute('data-tone', 'danger');
    expect(screen.getByText('48.8K').closest('[data-tone]')).toBeNull();
  });

  it('renders at most 7 stats and warns in dev about the rest', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const many = Array.from({ length: 9 }, (_, i) => ({
      key: `k${i}`,
      label: `Label ${i}`,
      value: String(i),
    }));
    render(StatStripHarness, { items: many });
    expect(screen.getByTestId('strip-under-test').querySelectorAll('dt')).toHaveLength(7);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/StatStrip.*7/);
  });

  it('puts a delta tooltip (the baseline it is measured against) on the delta line', () => {
    render(StatStripHarness, {
      items: [
        {
          key: 'req',
          label: 'Requests',
          value: '10',
          delta: { text: '32% vs yesterday', trend: 'up' as const, title: 'Yesterday: 7' },
        },
      ],
    });
    expect(screen.getByText('32% vs yesterday')).toHaveAttribute('title', 'Yesterday: 7');
  });

  it('puts a hover explanation on the label when the stat has a title', () => {
    render(StatStripHarness, {
      items: [{ key: 'tps', label: 'Avg TPS', value: '41', title: 'Tokens per second' }],
    });
    expect(screen.getByText('Avg TPS')).toHaveAttribute('title', 'Tokens per second');
  });

  it('renders nothing for an empty list', () => {
    render(StatStripHarness, { items: [] });
    expect(screen.queryByTestId('strip-under-test')).toBeNull();
  });

  it('sets the column minimum through a custom property (equal tracks)', () => {
    render(StatStripHarness, { items: three, min: '11rem' });
    expect(screen.getByTestId('strip-under-test').getAttribute('style')).toContain(
      '--stat-min: 11rem',
    );
  });
});
