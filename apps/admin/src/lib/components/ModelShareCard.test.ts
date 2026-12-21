import { render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import type { ModelShareRow } from '@helm/ui';
import ModelShareCard from './ModelShareCard.svelte';

vi.mock('layerchart', () => ({ PieChart: () => {}, Tooltip: {} }));

const rows: ModelShareRow[] = [
  { name: 'openai-codex/gpt-6.3-astra', tokens: 1700, cost: 1, share: 39, color: '#111' },
  { name: 'anthropic/claude-sonnet-5-5-long-name', tokens: 846, cost: 1, share: 20, color: '#222' },
];

describe('model share legend', () => {
  it('shows the full model names, wrapping instead of cutting them to "gpt…"', () => {
    render(ModelShareCard, { rows });
    const names = screen.getAllByTestId('model-share-name');
    expect(names.map((n) => n.textContent)).toEqual(rows.map((r) => r.name));
    for (const name of names) {
      expect(name.className).not.toMatch(/\btruncate\b/);
      expect(name.className).toMatch(/break-words|break-all/);
    }
  });

  it('measures its own card, not the page: the container is a parent of the layout switch', () => {
    const { container } = render(ModelShareCard, { rows });
    const root = container.firstElementChild as HTMLElement;
    // A container query never matches the element that is the container itself, so the
    // row/column switch must sit on a CHILD; on the root it would answer to the page width
    // and put the legend beside the donut in a card that is far too narrow for it.
    expect(root.className).toContain('@container');
    expect(root.className).not.toMatch(/@min-\[[^\]]+\]:flex-row/);
    expect((root.firstElementChild as HTMLElement).className).toMatch(/@min-\[[^\]]+\]:flex-row/);
  });
});
