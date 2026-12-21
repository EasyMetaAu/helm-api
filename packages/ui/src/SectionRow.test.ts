import { render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import SectionRowHarness from './test/SectionRowHarness.svelte';

describe('SectionRow', () => {
  it('is data-ui=section-row with its sections as direct children, in order', () => {
    render(SectionRowHarness);
    const row = screen.getByTestId('row-under-test');
    expect(row).toHaveAttribute('data-ui', 'section-row');
    expect([...row.children].map((child) => child.getAttribute('data-testid'))).toEqual([
      'first',
      'second',
    ]);
  });

  it('keeps every section flat: no frame, no span, the columns come from the page container', () => {
    render(SectionRowHarness);
    const row = screen.getByTestId('row-under-test');
    expect(row.className).toContain('ui-section-row');
    expect(row.className).not.toMatch(/col-span|border|rounded|shadow/);
    for (const section of row.children) {
      expect(section).toHaveAttribute('data-ui', 'section');
    }
  });
});
