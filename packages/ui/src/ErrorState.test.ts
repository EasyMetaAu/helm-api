import { render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import ErrorStateHarness from './test/ErrorStateHarness.svelte';

describe('ErrorState', () => {
  it('shows the status code, the title as h1 and the plain-language message', () => {
    render(ErrorStateHarness);
    expect(screen.getByTestId('error-status')).toHaveTextContent('404');
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByText('We could not find this account.')).toBeInTheDocument();
  });

  it('offers the primary link before the secondary link', () => {
    render(ErrorStateHarness);
    const links = screen.getAllByRole('link');
    expect(links.map((a) => a.textContent)).toEqual(['Back to Providers', 'Go to Overview']);
  });
});
