import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import { rankModels } from './chart/shape.js';
import ModelShareHarness from './test/ModelShareHarness.svelte';

const models = (count: number) =>
  Array.from({ length: count }, (_, i) => ({
    name: `provider/model-${i}`,
    tokens: 1000 - i * 90,
    cost: 1,
  }));

describe('ModelShare', () => {
  it('draws the donut with the same rows, in the same colours, as the list beside it', () => {
    render(ModelShareHarness, rankModels(models(8), { otherLabel: 'Other' }));
    const slices = screen.getAllByTestId('fake-slice');
    const dots = screen.getAllByTestId('model-share-dot');
    const names = screen.getAllByTestId('model-share-name');
    // five named models plus Other, in both
    expect(slices).toHaveLength(6);
    expect(dots).toHaveLength(slices.length);
    expect(slices.map((s) => s.dataset.name)).toEqual(names.map((n) => n.textContent));
    expect(slices.map((s) => s.style.backgroundColor)).toEqual(
      dots.map((d) => d.style.backgroundColor),
    );
    // the colours are really distinct per named slice
    expect(new Set(slices.map((s) => s.style.backgroundColor)).size).toBe(6);
  });

  it('keeps the donut on the folded rows when the list expands into single models', async () => {
    render(ModelShareHarness, rankModels(models(8), { otherLabel: 'Other' }));
    await fireEvent.click(screen.getByTestId('model-share-toggle'));
    expect(screen.getAllByTestId('model-share-row')).toHaveLength(8);
    expect(screen.getAllByTestId('fake-slice')).toHaveLength(6);
  });

  it('exposes the donut and the list under the stable test ids, in one container', () => {
    const { container } = render(ModelShareHarness, rankModels(models(3), { otherLabel: 'Other' }));
    const donut = screen.getByTestId('model-donut');
    expect(donut).toContainElement(screen.getByTestId('fake-donut'));
    expect(screen.getByTestId('model-share-list')).toBeInTheDocument();
    // The container must be a PARENT of the row/column switch (a container query never
    // matches the container itself).
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toContain('@container');
    expect(root.className).not.toMatch(/@min-\[[^\]]+\]:flex-row/);
    expect((root.firstElementChild as HTMLElement).className).toMatch(/@min-\[[^\]]+\]:flex-row/);
  });
});
