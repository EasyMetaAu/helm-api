import { render, screen, within } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import RoutingFlow from './RoutingFlow.svelte';

describe('RoutingFlow', () => {
  it('lists the pipeline in request order, each step a link to its page', () => {
    render(RoutingFlow, { current: 'policies' });
    const nav = screen.getByRole('navigation', { name: 'Routing flow' });
    const links = within(nav).getAllByRole('link');
    expect(links.map((a) => [a.textContent?.trim(), a.getAttribute('href')])).toEqual([
      ['Classification', '/classifier'],
      ['Routing rules', '/policies'],
      ['Lanes', '/lanes'],
      ['Providers', '/providers'],
    ]);
  });

  it('highlights only the current page and marks it for assistive tech', () => {
    render(RoutingFlow, { current: 'lanes' });
    const current = screen.getByRole('link', { name: 'Lanes' });
    expect(current).toHaveAttribute('aria-current', 'page');
    expect(current).toHaveClass('bg-brand-soft');
    const other = screen.getByRole('link', { name: 'Classification' });
    expect(other).not.toHaveAttribute('aria-current');
    expect(other).not.toHaveClass('bg-brand-soft');
  });

  it('scrolls sideways on a phone instead of wrapping', () => {
    render(RoutingFlow, { current: 'classifier' });
    const nav = screen.getByTestId('routing-flow');
    expect(nav).toHaveClass('overflow-x-auto');
    expect(screen.getByRole('link', { name: 'Providers' })).toHaveClass('whitespace-nowrap');
  });
});
