import { render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import TrendLegend from './test/TrendLegendHarness.svelte';

describe('TrendLegend', () => {
  it('lists every series by name in order, as one line', () => {
    render(TrendLegend);
    const items = screen.getAllByRole('listitem');
    expect(items.map((li) => li.textContent?.trim())).toEqual(['Input', 'Cached', 'Output']);
  });

  it('draws a solid swatch, or a dashed one for a dashed series', () => {
    const { container } = render(TrendLegend);
    const swatches = [...container.querySelectorAll<HTMLElement>('[data-ui=legend-swatch]')];
    expect(swatches.map((s) => s.dataset.dashed ?? 'false')).toEqual(['false', 'true', 'false']);
  });
});
