import { render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import SkeletonRows from './SkeletonRows.svelte';

describe('SkeletonRows', () => {
  it('draws the asked number of rows, hidden from assistive tech', () => {
    render(SkeletonRows, { rows: 3, testid: 'sk' });
    const el = screen.getByTestId('sk');
    expect(el).toHaveAttribute('aria-hidden', 'true');
    expect(el.querySelectorAll('.skeleton-row')).toHaveLength(3);
    expect(el.querySelectorAll('.skeleton-row:first-child > div')).toHaveLength(2);
  });

  it('draws one bar per row for a name-only list', () => {
    render(SkeletonRows, { rows: 2, lines: 1, testid: 'sk' });
    expect(screen.getByTestId('sk').querySelectorAll('.skeleton-row:first-child > div')).toHaveLength(1);
  });
});
