import { render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import PageHarness from './test/PageHarness.svelte';

describe('Page', () => {
  it('is the one page root: data-ui=page, forwards testid, one h1', () => {
    render(PageHarness);
    const root = screen.getByTestId('page-under-test');
    expect(root).toHaveAttribute('data-ui', 'page');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'API Keys' })).toBeInTheDocument();
    expect(screen.getByText('Keys for your clients.')).toBeInTheDocument();
    expect(screen.getByTestId('page-child')).toBeInTheDocument();
  });

  it('never caps the page width: no max-w and no mx-auto on the root or the body', () => {
    render(PageHarness);
    const root = screen.getByTestId('page-under-test');
    const body = root.querySelector('.ui-page-body');
    expect(body).not.toBeNull();
    for (const el of [root, body as Element]) {
      expect(el.getAttribute('class') ?? '').not.toMatch(/\bmax-w-|\bmx-auto\b/);
    }
  });

  it('is a size container so the spacing tokens follow the page, not the viewport', () => {
    render(PageHarness);
    expect(screen.getByTestId('page-under-test')).toHaveClass('ui-page');
  });

  it('renders meta and actions through the shared page header (primary last)', () => {
    render(PageHarness, { withActions: true });
    expect(screen.getByText('Updated just now')).toBeInTheDocument();
    const actions = screen.getByTestId('page-header-actions');
    expect(
      within(actions)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Refresh', 'New key']);
  });

  it('shows a back breadcrumb link when asked', () => {
    render(PageHarness, { withBack: true });
    const nav = screen.getByRole('navigation', { name: 'API Keys' });
    expect(within(nav).getByRole('link', { name: /API Keys/ })).toHaveAttribute('href', '/keys');
    expect(nav).toHaveAttribute('data-testid', 'page-back');
  });

  it('renders the tabs strip under the header and forwards onselect', async () => {
    const onselect = vi.fn();
    const user = userEvent.setup();
    render(PageHarness, { withTabs: true, onselect });
    const list = screen.getByRole('tablist', { name: 'Key views' });
    expect(within(list).getAllByRole('tab')).toHaveLength(2);
    await user.click(within(list).getByRole('tab', { name: /Usage/ }));
    expect(onselect).toHaveBeenCalledWith('usage');
  });

  it('loading: shows a busy status instead of the children, keeps the title', () => {
    render(PageHarness, { state: 'loading' });
    expect(screen.getByRole('heading', { level: 1, name: 'API Keys' })).toBeInTheDocument();
    expect(screen.queryByTestId('page-child')).toBeNull();
    expect(screen.getByRole('status')).toHaveAccessibleName('Loading');
    expect(screen.getByTestId('page-under-test')).toHaveAttribute('aria-busy', 'true');
  });

  it('error: shows the message and a retry button instead of the children', async () => {
    const onretry = vi.fn();
    const user = userEvent.setup();
    render(PageHarness, { state: 'error', onretry });
    expect(screen.queryByTestId('page-child')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load the key.');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onretry).toHaveBeenCalledTimes(1);
  });
});
