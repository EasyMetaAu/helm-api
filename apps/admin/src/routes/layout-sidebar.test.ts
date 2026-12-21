import { createRawSnippet } from 'svelte';
import { fireEvent, render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accountPrivacy, setAccountPrivacy } from '$lib/account-privacy';
import { resetMockPage, setMockPage } from '$lib/test/app-stores.mock';
import Layout from './+layout.svelte';

vi.mock('$lib/api/gateway.js', () => ({
  getHealth: () => Promise.resolve('online'),
  getVersion: () => Promise.reject(new Error('offline')),
}));
vi.mock('$lib/api/github.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/api/github.js')>();
  return { ...actual, getStarCount: () => Promise.resolve(null) };
});

const children = createRawSnippet(() => ({ render: () => '<p>Page content</p>' }));

function setViewport(width: number): void {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
}

const sidebar = () => screen.getByRole('navigation', { name: 'Main navigation' });
const tabBar = () => screen.getByTestId('bottom-tab-bar');

beforeEach(() => {
  window.localStorage.clear();
  setViewport(1440);
  resetMockPage();
  setAccountPrivacy(false);
});
afterEach(() => resetMockPage());

describe('admin sidebar', () => {
  it('collapses to icon-only navigation and expands again', async () => {
    const { container } = render(Layout, { children });
    const aside = container.querySelector('aside');

    expect(aside).toHaveClass('lg:w-56');
    expect(screen.getByText('LLM Gateway')).toBeInTheDocument();

    await fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));

    expect(aside).toHaveClass('lg:w-16');
    expect(screen.getByText('LLM Gateway').parentElement).toHaveClass('hidden');
    expect(screen.getByRole('link', { name: 'Settings' })).toBeInTheDocument();

    await fireEvent.click(screen.getByRole('button', { name: 'Expand' }));

    expect(aside).toHaveClass('lg:w-56');
    expect(screen.getByText('LLM Gateway')).toBeInTheDocument();
  });

  it('groups the modules by task: Overview, Connect, Routing, Operate, System', () => {
    render(Layout, { children });
    const nav = within(sidebar());
    const labels = [...sidebar().querySelectorAll('[data-nav-group]')].map((g) =>
      g.textContent?.trim(),
    );
    expect(labels).toEqual(['Connect', 'Routing', 'Operate', 'System']);
    expect(nav.getAllByRole('link').map((a) => a.getAttribute('aria-label'))).toEqual([
      'Overview',
      'Providers',
      'API Keys',
      'Lanes',
      'Routing rules',
      'Classification',
      'Requests',
      'Memory',
      'Settings',
    ]);
  });

  it('shows a group label above its items and no divider lines', () => {
    render(Layout, { children });
    const group = sidebar().querySelector('[data-nav-group="Routing"]');
    expect(group).toHaveClass('text-caption');
    expect(group).toHaveClass('text-ink-faint');
    expect(sidebar().querySelector('hr, [class*="border-t"], [class*="divide-"]')).toBeNull();
  });

  it('marks the current module and highlights it with the brand-soft background', () => {
    setMockPage({ path: '/requests/abc', route: { id: '/requests/[traceId]' } });
    render(Layout, { children });
    const current = within(sidebar()).getByRole('link', { name: 'Requests' });
    expect(current).toHaveAttribute('aria-current', 'page');
    expect(current).toHaveClass('bg-brand-soft');
  });

  it('every module link goes to that module entry page', () => {
    render(Layout, { children });
    const hrefs = within(sidebar())
      .getAllByRole('link')
      .map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual([
      '/',
      '/providers',
      '/keys',
      '/lanes',
      '/policies',
      '/classifier',
      '/requests',
      '/memory',
      '/settings',
    ]);
  });

  it('remembers the user choice in localStorage and restores it', async () => {
    const first = render(Layout, { children });
    await fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
    expect(window.localStorage.getItem('helm_admin_sidebar')).toBe('collapsed');
    first.unmount();

    const second = render(Layout, { children });
    expect(second.container.querySelector('aside')).toHaveClass('lg:w-16');
    await fireEvent.click(screen.getByRole('button', { name: 'Expand' }));
    expect(window.localStorage.getItem('helm_admin_sidebar')).toBe('expanded');
  });

  it('defaults to the icon rail between 1024 and 1279px, expanded from 1280px', () => {
    setViewport(1100);
    const narrow = render(Layout, { children });
    expect(narrow.container.querySelector('aside')).toHaveClass('lg:w-16');
    narrow.unmount();
    setViewport(1280);
    const wide = render(Layout, { children });
    expect(wide.container.querySelector('aside')).toHaveClass('lg:w-56');
  });

  it('lets a saved choice win over the width default', () => {
    setViewport(1100);
    window.localStorage.setItem('helm_admin_sidebar', 'expanded');
    const { container } = render(Layout, { children });
    expect(container.querySelector('aside')).toHaveClass('lg:w-56');
  });

  it('is an icon rail without a hamburger below 1024px; the old drawer is gone', () => {
    const { container } = render(Layout, { children });
    expect(container.querySelector('aside')).toHaveClass('w-16');
    expect(container.querySelector('aside')).toHaveClass('hidden', 'sm:flex');
    expect(screen.queryByRole('button', { name: 'Open navigation' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Close navigation' })).not.toBeInTheDocument();
  });

  it('shows the label in a top-layer tooltip when the rail hides it', async () => {
    const user = userEvent.setup();
    render(Layout, { children });
    await fireEvent.click(screen.getByRole('button', { name: 'Collapse' }));
    await user.hover(within(sidebar()).getByRole('link', { name: 'Providers' }));
    const tip = screen.getByRole('tooltip');
    expect(tip).toHaveTextContent('Providers');
    expect(tip.parentElement).toBe(document.body);
  });

  it('keeps the plain-words description as the tooltip when the sidebar is expanded', async () => {
    const user = userEvent.setup();
    render(Layout, { children });
    await user.hover(within(sidebar()).getByRole('link', { name: 'Providers' }));
    expect(screen.getByRole('tooltip')).toHaveTextContent('Connect AI subscriptions');
  });
});

describe('admin phone shell', () => {
  it('has a bottom tab bar: Overview, Requests, Providers, API Keys and More', () => {
    render(Layout, { children });
    const bar = within(tabBar());
    expect(bar.getAllByRole('link').map((a) => a.textContent?.trim())).toEqual([
      'Overview',
      'Requests',
      'Providers',
      'API Keys',
    ]);
    expect(bar.getByRole('button', { name: 'More' })).toBeInTheDocument();
    expect(tabBar()).toHaveClass('sm:hidden');
    expect(tabBar().className).toContain('safe-area-inset-bottom');
  });

  it('marks the current tab, and More when the page is one of the other modules', () => {
    setMockPage({ path: '/providers', route: { id: '/providers' } });
    const first = render(Layout, { children });
    expect(within(tabBar()).getByRole('link', { name: 'Providers' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    first.unmount();

    setMockPage({ path: '/lanes', route: { id: '/lanes' } });
    render(Layout, { children });
    expect(within(tabBar()).getByRole('button', { name: 'More' })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('More opens a sheet listing every module grouped like the sidebar, plus the account menu', async () => {
    const user = userEvent.setup();
    render(Layout, { children });
    await user.click(within(tabBar()).getByRole('button', { name: 'More' }));
    const sheet = screen.getByRole('dialog', { name: 'More' });
    const inSheet = within(sheet);
    expect(
      [...sheet.querySelectorAll('[data-nav-group]')].map((g) => g.textContent?.trim()),
    ).toEqual(['Connect', 'Routing', 'Operate', 'System']);
    const moduleLinks = within(inSheet.getByRole('navigation', { name: 'Main navigation' }));
    expect(moduleLinks.getAllByRole('link').map((a) => a.textContent?.trim())).toEqual([
      'Overview',
      'Providers',
      'API Keys',
      'Lanes',
      'Routing rules',
      'Classification',
      'Requests',
      'Memory',
      'Settings',
    ]);
    expect(inSheet.getByRole('radiogroup', { name: 'Language' })).toBeInTheDocument();
    expect(inSheet.getByRole('switch', { name: 'Privacy mode' })).toBeInTheDocument();
    expect(inSheet.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('closes the sheet when a destination is chosen', async () => {
    const user = userEvent.setup();
    render(Layout, { children });
    await user.click(within(tabBar()).getByRole('button', { name: 'More' }));
    await user.click(
      within(screen.getByRole('dialog', { name: 'More' })).getByRole('link', { name: 'Lanes' }),
    );
    expect(screen.queryByRole('dialog', { name: 'More' })).not.toBeInTheDocument();
  });

  it('lets the document scroll on a phone and pads content above the tab bar', () => {
    const { container } = render(Layout, { children });
    const root = container.querySelector('[data-testid="admin-shell"]');
    expect(root).toHaveClass('min-h-dvh', 'sm:h-dvh');
    const main = container.querySelector('main');
    expect(main).toHaveClass('sm:overflow-y-auto');
    expect(main?.className).toContain('safe-area-inset-bottom');
    expect(main).not.toHaveClass('overflow-y-auto');
  });
});

describe('admin header', () => {
  it('is 56px with a light bottom border, health on the right and ONE account menu', () => {
    render(Layout, { children });
    const header = screen.getByRole('banner');
    expect(header).toHaveClass('h-14', 'border-b', 'border-border');
    expect(within(header).getByTestId('gateway-health')).toBeInTheDocument();
    expect(
      within(header)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Account menu']);
    expect(within(header).queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
  });

  it('account menu holds language, privacy mode, version/GitHub and a labelled sign out', async () => {
    const user = userEvent.setup();
    render(Layout, { children });
    await user.click(screen.getByRole('button', { name: 'Account menu' }));
    const menu = within(screen.getByRole('dialog', { name: 'Account menu' }));
    expect(menu.getByRole('radiogroup', { name: 'Language' })).toBeInTheDocument();
    expect(menu.getByRole('switch', { name: 'Privacy mode' })).toBeInTheDocument();
    expect(menu.getByTestId('github-link')).toBeInTheDocument();
    const signOut = menu.getByRole('button', { name: 'Sign out' });
    expect(signOut.closest('form')).toHaveAttribute('action', '/logout');
  });

  it('privacy mode from the account menu drives the shared privacy store', async () => {
    const user = userEvent.setup();
    render(Layout, { children });
    await user.click(screen.getByRole('button', { name: 'Account menu' }));
    await user.click(screen.getByRole('switch', { name: 'Privacy mode' }));
    expect(get(accountPrivacy)).toBe(true);
    expect(window.localStorage.getItem('helm_admin_account_privacy')).toBe('on');
  });

  it('list pages have no breadcrumb', () => {
    setMockPage({ path: '/requests', route: { id: '/requests' } });
    render(Layout, { children });
    expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).not.toBeInTheDocument();
  });

  it('request detail shows Requests › Request details; the parent honors ?from=', () => {
    const from = '/requests?status=error&page=3';
    setMockPage({
      path: '/requests/abc',
      route: { id: '/requests/[traceId]' },
      data: { backTo: from },
    });
    render(Layout, { children });
    const crumbs = within(screen.getByRole('navigation', { name: 'Breadcrumb' }));
    expect(crumbs.getByRole('link', { name: 'Requests' })).toHaveAttribute('href', from);
    expect(crumbs.getByRole('link', { name: 'Requests' })).toHaveAttribute(
      'data-testid',
      'back-to-requests',
    );
    expect(crumbs.getByText('Request details')).toHaveAttribute('aria-current', 'page');
  });

  it('key detail shows API Keys › the key name', () => {
    setMockPage({
      path: '/keys/k1',
      route: { id: '/keys/[keyId]' },
      data: { key: { name: 'CI bot' } },
    });
    render(Layout, { children });
    const crumbs = within(screen.getByRole('navigation', { name: 'Breadcrumb' }));
    expect(crumbs.getByRole('link', { name: 'API Keys' })).toHaveAttribute('href', '/keys');
    expect(crumbs.getByText('CI bot')).toBeInTheDocument();
  });

  it('shows the logo mark for the phone header instead of repeating the page title', () => {
    render(Layout, { children });
    const header = screen.getByRole('banner');
    const logo = within(header).getByTestId('header-logo');
    expect(logo).toHaveClass('sm:hidden');
    expect(logo).toHaveAttribute('href', '/');
  });
});

describe('admin page surface', () => {
  it('is white: the main area uses the surface token, canvas grey is only for table heads and bands', () => {
    render(Layout, { children });
    const main = screen.getByRole('main');
    expect(main).toHaveClass('bg-surface');
    expect(main).not.toHaveClass('bg-canvas');
  });
});
