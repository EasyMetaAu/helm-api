import { render, screen, within } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import PageHeaderHarness from './test/PageHeaderHarness.svelte';

describe('PageHeader', () => {
  it('renders the title as the single h1', () => {
    render(PageHeaderHarness);
    expect(screen.getByRole('heading', { level: 1, name: 'API Keys' })).toBeInTheDocument();
  });

  it('shows the one-line description only when given', () => {
    const { rerender } = render(PageHeaderHarness, { description: 'Keys for your clients.' });
    expect(screen.getByText('Keys for your clients.')).toHaveClass('section-desc');
    rerender({ description: undefined });
    expect(screen.queryByText('Keys for your clients.')).not.toBeInTheDocument();
  });

  it('renders the meta line, title extra and action slots when provided', () => {
    render(PageHeaderHarness, { withMeta: true, withActions: true, withExtra: true });
    expect(screen.getByText('Updated just now')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'What is this?' })).toBeInTheDocument();
    const actions = screen.getByTestId('page-header-actions');
    expect(within(actions).getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
    expect(within(actions).getByRole('button', { name: 'New key' })).toBeInTheDocument();
  });

  it('puts the primary action last so it sits at the far end', () => {
    render(PageHeaderHarness, { withActions: true });
    const buttons = within(screen.getByTestId('page-header-actions')).getAllByRole('button');
    expect(buttons.map((b) => b.textContent)).toEqual(['Refresh', 'New key']);
  });

  it('omits the actions container when there are no actions', () => {
    render(PageHeaderHarness);
    expect(screen.queryByTestId('page-header-actions')).not.toBeInTheDocument();
  });
});
