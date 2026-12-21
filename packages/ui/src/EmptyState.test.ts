import { render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import EmptyStateHarness from './test/EmptyStateHarness.svelte';

describe('EmptyState', () => {
  it('is one muted sentence, not a dashed box', () => {
    render(EmptyStateHarness);
    const el = screen.getByTestId('empty-under-test');
    expect(el).toHaveAttribute('data-ui', 'empty-state');
    expect(el).toHaveTextContent('No keys yet.');
    const cls = el.getAttribute('class') ?? '';
    expect(cls).toContain('text-ink-muted');
    expect(cls).not.toMatch(/\b(border|bg-|rounded)/);
  });

  it('shows the description and the next action when given', () => {
    render(EmptyStateHarness, {
      description: 'Keys let clients call the gateway.',
      withAction: true,
    });
    expect(screen.getByText('Keys let clients call the gateway.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Create a key' })).toHaveAttribute('href', '/keys/new');
  });
});
