import { render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import TileGridHarness from './test/TileGridHarness.svelte';

describe('TileGrid', () => {
  it('is data-ui=tile-grid with every child inside', () => {
    render(TileGridHarness);
    expect(screen.getByTestId('tiles-under-test')).toHaveAttribute('data-ui', 'tile-grid');
    expect(screen.getAllByTestId('tile')).toHaveLength(3);
  });

  it('uses equal tracks only: repeat(auto-fill, minmax(..., 1fr)), never a span', () => {
    render(TileGridHarness);
    const el = screen.getByTestId('tiles-under-test');
    expect(el.getAttribute('class')).toContain('tile-grid');
    expect(el.getAttribute('style')).toContain('--tile-min: 18rem');
    expect(el.getAttribute('class')).not.toMatch(/col-span/);
  });

  it('caps the number of columns with max', () => {
    render(TileGridHarness, { min: '14rem', max: 4 });
    const style = screen.getByTestId('tiles-under-test').getAttribute('style') ?? '';
    expect(style).toContain('--tile-min: 14rem');
    expect(style).toContain('--tile-max: 4');
  });
});
