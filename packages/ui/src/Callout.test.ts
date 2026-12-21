import { render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import CalloutHarness from './test/CalloutHarness.svelte';

describe('Callout', () => {
  it('renders the message with data-ui=callout and the tone', () => {
    render(CalloutHarness, { tone: 'warn' });
    const el = screen.getByTestId('callout-under-test');
    expect(el).toHaveAttribute('data-ui', 'callout');
    expect(el).toHaveAttribute('data-tone', 'warn');
    expect(el).toHaveTextContent('Something needs attention.');
  });

  it('is a polite status for info/success and an alert for warn/danger', () => {
    const { rerender } = render(CalloutHarness, { tone: 'info' });
    expect(screen.getByRole('status')).toBe(screen.getByTestId('callout-under-test'));
    rerender({ tone: 'success' });
    expect(screen.getByRole('status')).toBeInTheDocument();
    rerender({ tone: 'danger' });
    expect(screen.getByRole('alert')).toBe(screen.getByTestId('callout-under-test'));
    rerender({ tone: 'warn' });
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('shows an optional bold title, icon and actions', () => {
    render(CalloutHarness, { title: 'Heads up', withIcon: true, withActions: true });
    expect(screen.getByText('Heads up')).toHaveClass('font-semibold');
    expect(screen.getByTestId('callout-icon')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Fix it' })).toBeInTheDocument();
  });

  it('uses the soft status tokens, not raw palette shades', () => {
    render(CalloutHarness, { tone: 'danger' });
    const cls = screen.getByTestId('callout-under-test').getAttribute('class') ?? '';
    expect(cls).toContain('bg-danger-soft');
    expect(cls).not.toMatch(/\b(red|amber|slate)-\d/);
  });
});
