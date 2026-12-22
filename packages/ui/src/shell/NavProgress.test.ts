import { render, screen, waitFor } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import NavProgress from './NavProgress.svelte';

// The bar is a pure function of the `active` flag the app derives from its router: true
// while a navigation (and its page `load`, where the API call happens) runs, false when idle.
const bar = () => screen.getByTestId('nav-progress');
const valueNow = () => Number(bar().getAttribute('aria-valuenow'));

describe('NavProgress', () => {
  it('stays hidden and at zero while no navigation is in progress', () => {
    render(NavProgress, { active: false, label: 'Loading' });
    expect(bar()).toHaveAttribute('aria-hidden', 'true');
    expect(valueNow()).toBe(0);
  });

  it('appears and reports forward progress the moment a navigation starts', async () => {
    const view = render(NavProgress, { active: false, label: 'Loading' });
    await view.rerender({ active: true, label: 'Loading' });
    await waitFor(() => {
      expect(bar()).toHaveAttribute('aria-hidden', 'false');
      expect(valueNow()).toBeGreaterThan(0);
    });
    expect(bar()).toHaveAttribute('aria-label', 'Loading');
  });

  it('snaps to 100% and then hides once the navigation resolves', async () => {
    const view = render(NavProgress, { active: true, label: 'Loading' });
    await waitFor(() => expect(bar()).toHaveAttribute('aria-hidden', 'false'));

    await view.rerender({ active: false, label: 'Loading' });
    await waitFor(() => expect(valueNow()).toBe(100));
    await waitFor(() => expect(bar()).toHaveAttribute('aria-hidden', 'true'));
  });
});
