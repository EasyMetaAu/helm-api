import { render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import AttentionLine from './AttentionLine.svelte';

const items = [
  {
    kind: 'errors',
    tone: 'warning' as const,
    label: '5 errors (1.8%)',
    href: '/admin/requests?status=error',
  },
  { kind: 'keys', tone: 'danger' as const, label: '1 key over budget', href: '/admin/keys' },
];

describe('AttentionLine', () => {
  it('draws nothing when there is nothing to report', () => {
    const { container } = render(AttentionLine, { items: [], label: 'Needs attention' });
    expect(container.textContent?.trim()).toBe('');
    expect(screen.queryByTestId('attention-strip')).toBeNull();
  });

  it('shows each item as a plain text link with a status dot and its destination', () => {
    render(AttentionLine, { items, label: 'Needs attention' });
    expect(screen.getByRole('list', { name: 'Needs attention' })).toBeInTheDocument();
    const errors = screen.getByTestId('attention-errors');
    expect(errors).toHaveAttribute('href', '/admin/requests?status=error');
    expect(errors).toHaveTextContent('5 errors (1.8%)');
    expect(errors.className).toContain('text-warning-fg');
    expect(errors.querySelector('[data-ui=status-dot]')).not.toBeNull();
    // a link, not a chip: no border, no fill
    expect(errors.className).not.toMatch(/\bborder\b|bg-warning-soft|bg-danger-soft|rounded-lg/);
    expect(screen.getByTestId('attention-keys').className).toContain('text-danger-fg');
  });
});
