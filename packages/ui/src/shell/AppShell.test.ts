import { fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import AppShellHarness from '../test/AppShellHarness.svelte';

function setViewport(width: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
}

const sidebar = () => screen.getByRole('navigation', { name: 'Main navigation' });

beforeEach(() => {
  window.localStorage.clear();
  setViewport(1440);
});
afterEach(() => window.localStorage.clear());

describe('AppShell sidebar', () => {
  it('renders the brand block, the groups and every module link under the base path', () => {
    const { container } = render(AppShellHarness);
    expect(container.querySelector('aside')).toHaveTextContent('Helm');
    expect(container.querySelector('aside')).toHaveTextContent('My usage');
    expect(
      [...sidebar().querySelectorAll('[data-nav-group]')].map((g) => g.textContent?.trim()),
    ).toEqual(['Use', 'Settings']);
    expect(
      within(sidebar())
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual([
      '/portal/',
      '/portal/requests',
      '/portal/memory',
      '/portal/connect',
      '/portal/account',
    ]);
  });

  it('marks the current module with aria-current and the brand-soft background', () => {
    render(AppShellHarness, { pathname: '/portal/requests/abc' });
    const current = within(sidebar()).getByRole('link', { name: 'Requests' });
    expect(current).toHaveAttribute('aria-current', 'page');
    expect(current).toHaveClass('bg-brand-soft');
    expect(within(sidebar()).getByRole('link', { name: 'Overview' })).not.toHaveAttribute(
      'aria-current',
    );
  });

  it('collapses to the icon rail and remembers the choice under the app storage key', async () => {
    const { container } = render(AppShellHarness);
    const aside = container.querySelector('aside');
    expect(aside).toHaveClass('lg:w-56');
    await fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
    expect(aside).toHaveClass('lg:w-16');
    expect(window.localStorage.getItem('test_sidebar')).toBe('collapsed');
    await fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    expect(window.localStorage.getItem('test_sidebar')).toBe('expanded');
  });

  it('defaults to the rail below 1280px and lets a saved choice win', () => {
    setViewport(1100);
    const narrow = render(AppShellHarness);
    expect(narrow.container.querySelector('aside')).toHaveClass('lg:w-16');
    narrow.unmount();
    window.localStorage.setItem('test_sidebar', 'expanded');
    const saved = render(AppShellHarness);
    expect(saved.container.querySelector('aside')).toHaveClass('lg:w-56');
  });

  it('names a rail item in a top-layer tooltip and an expanded one by its description', async () => {
    const user = userEvent.setup();
    render(AppShellHarness);
    await user.hover(within(sidebar()).getByRole('link', { name: 'Requests' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent('Your requests');
  });
});

describe('AppShell top bar', () => {
  it('shows no breadcrumb on a list page and the phone logo instead', () => {
    render(AppShellHarness);
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).not.toBeInTheDocument();
    expect(screen.getByTestId('header-logo')).toHaveAttribute('href', '/portal/');
  });

  it('shows the trail with the parent as a link and the last crumb as the current page', () => {
    render(AppShellHarness, {
      crumbs: [
        { label: 'Requests', href: '/portal/requests?status=error', testid: 'back-to-requests' },
        { label: 'Request details' },
      ],
    });
    const trail = within(screen.getByRole('navigation', { name: 'Breadcrumb' }));
    expect(trail.getByRole('link', { name: 'Requests' })).toHaveAttribute(
      'href',
      '/portal/requests?status=error',
    );
    expect(trail.getByText('Request details')).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByTestId('header-logo')).not.toBeInTheDocument();
  });

  it('puts the account button with its short text in the right cluster', async () => {
    const user = userEvent.setup();
    render(AppShellHarness);
    const header = screen.getByRole('banner');
    const button = within(header).getByRole('button', { name: 'Key menu' });
    expect(button).toHaveTextContent('helm…zSk');
    await user.click(button);
    expect(screen.getByText('Menu body')).toBeInTheDocument();
  });
});

describe('AppShell phone navigation', () => {
  it('pins four tabs and a More button, and More owns the modules that are not pinned', () => {
    render(AppShellHarness, { pathname: '/portal/account' });
    const bar = within(screen.getByTestId('bottom-tab-bar'));
    expect(bar.getAllByRole('link').map((a) => a.textContent?.trim())).toEqual([
      'Overview',
      'Requests',
      'Memory',
      'Connect',
    ]);
    expect(bar.getByRole('button', { name: 'More' })).toHaveAttribute('aria-current', 'page');
  });

  it('opens the More sheet with the grouped modules and the app menu, and closes on a choice', async () => {
    const user = userEvent.setup();
    render(AppShellHarness);
    await user.click(
      within(screen.getByTestId('bottom-tab-bar')).getByRole('button', { name: 'More' }),
    );
    const sheet = screen.getByRole('dialog', { name: 'More' });
    expect(within(sheet).getByText('More menu body')).toBeInTheDocument();
    expect(
      [...sheet.querySelectorAll('[data-nav-group]')].map((g) => g.textContent?.trim()),
    ).toEqual(['Use', 'Settings']);
    await user.click(within(sheet).getByRole('link', { name: 'My key' }));
    expect(screen.queryByRole('dialog', { name: 'More' })).not.toBeInTheDocument();
  });
});

describe('AppShell route changes', () => {
  it('shows the progress bar while a navigation is in flight and the skeleton after a grace delay', async () => {
    const view = render(AppShellHarness, { navigation: null });
    expect(screen.getByTestId('nav-progress')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByTestId('page-skeleton')).not.toBeInTheDocument();

    await view.rerender({ navigation: { from: '/', to: '/requests' } });
    await waitFor(() =>
      expect(screen.getByTestId('nav-progress')).toHaveAttribute('aria-hidden', 'false'),
    );
    expect(screen.getByText('Page content')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('page-skeleton')).toBeInTheDocument());
    expect(screen.queryByText('Page content')).not.toBeInTheDocument();

    await view.rerender({ navigation: null });
    await waitFor(() => expect(screen.queryByTestId('page-skeleton')).not.toBeInTheDocument());
    expect(screen.getByText('Page content')).toBeInTheDocument();
  });

  it('keeps the page visible for a change inside the same route', async () => {
    const view = render(AppShellHarness, { navigation: null });
    await view.rerender({ navigation: { from: '/requests', to: '/requests' } });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(screen.queryByTestId('page-skeleton')).not.toBeInTheDocument();
    expect(screen.getByText('Page content')).toBeInTheDocument();
  });
});

describe('AppShell page surface', () => {
  it('is a fixed frame from 640px with the document scrolling on a phone', () => {
    const { container } = render(AppShellHarness);
    const root = container.querySelector('[data-testid="portal-shell"]');
    expect(root).toHaveClass('min-h-dvh', 'sm:h-dvh');
    const main = screen.getByRole('main');
    expect(main).toHaveClass('sm:overflow-y-auto');
    expect(main.className).toContain('safe-area-inset-bottom');
  });
});
