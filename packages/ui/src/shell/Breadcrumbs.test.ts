import { render, screen, within } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import Breadcrumbs from './Breadcrumbs.svelte';

describe('Breadcrumbs', () => {
  it('renders parent crumbs as links and the last one as the current page', () => {
    render(Breadcrumbs, {
      label: 'Breadcrumb',
      crumbs: [
        { label: 'Requests', href: '/requests?status=error', testid: 'back-to-requests' },
        { label: 'Request details' },
      ],
    });
    const nav = screen.getByRole('navigation', { name: 'Breadcrumb' });
    const parent = within(nav).getByRole('link', { name: 'Requests' });
    expect(parent).toHaveAttribute('href', '/requests?status=error');
    expect(parent).toHaveAttribute('data-testid', 'back-to-requests');
    const current = within(nav).getByText('Request details');
    expect(current).toHaveAttribute('aria-current', 'page');
    expect(within(nav).queryByRole('link', { name: 'Request details' })).not.toBeInTheDocument();
  });

  it('names the trail with the label the app translated', () => {
    render(Breadcrumbs, {
      label: '面包屑',
      crumbs: [{ label: '请求', href: '/r' }, { label: '请求详情' }],
    });
    expect(screen.getByRole('navigation', { name: '面包屑' })).toBeInTheDocument();
  });

  it('renders nothing for an empty trail', () => {
    render(Breadcrumbs, { label: 'Breadcrumb', crumbs: [] });
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });
});
