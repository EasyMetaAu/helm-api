import { render, screen } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { describe, expect, it } from 'vitest';
import { canvasActive } from './canvas.js';
import ErrorStateHarness from './test/ErrorStateHarness.svelte';

describe('ErrorState', () => {
  it('shows the status code, the title as h1 and the plain-language message', () => {
    render(ErrorStateHarness);
    expect(screen.getByTestId('error-status')).toHaveTextContent('404');
    expect(screen.getByRole('heading', { level: 1, name: 'Page not found' })).toBeInTheDocument();
    expect(screen.getByText('We could not find this account.')).toBeInTheDocument();
  });

  it('is one white card centred on the grey canvas (v3), and releases the canvas when it goes', () => {
    const { unmount } = render(ErrorStateHarness);
    expect(screen.getByTestId('error-state')).toHaveAttribute('data-ui', 'card');
    expect(get(canvasActive)).toBe(1);
    unmount();
    expect(get(canvasActive)).toBe(0);
  });

  it('offers the primary link before the secondary link', () => {
    render(ErrorStateHarness);
    const links = screen.getAllByRole('link');
    expect(links.map((a) => a.textContent)).toEqual(['Back to Providers', 'Go to Overview']);
  });
});
