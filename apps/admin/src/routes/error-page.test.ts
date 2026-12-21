import { render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import { resetMockPage, setMockPage } from '$lib/test/app-stores.mock';
import ErrorPage from './+error.svelte';

afterEach(() => resetMockPage());

describe('admin error page', () => {
  it('explains a missing account in plain words and links back to Providers and Overview', () => {
    setMockPage({ path: '/providers/gone', status: 404, error: { message: 'Not Found' } });
    render(ErrorPage);
    expect(screen.getByTestId('error-status')).toHaveTextContent('404');
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'We could not find this account. It may have been removed, or the link may be wrong.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to Providers' })).toHaveAttribute(
      'href',
      '/providers',
    );
    expect(screen.getByRole('link', { name: 'Go to Overview' })).toHaveAttribute('href', '/');
  });

  it('never shows the raw error text from the server', () => {
    setMockPage({ path: '/keys/x', status: 500, error: { message: 'TypeError: boom at line 3' } });
    render(ErrorPage);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Something went wrong' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/TypeError|boom/)).not.toBeInTheDocument();
  });

  it('offers only the overview when the path belongs to no module', () => {
    setMockPage({ path: '/nowhere', status: 404 });
    render(ErrorPage);
    expect(screen.getByRole('link', { name: 'Go to Overview' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Back to/ })).not.toBeInTheDocument();
  });
});
