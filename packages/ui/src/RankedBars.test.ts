import { fireEvent, render, screen, within } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import type { ModelRankRow } from './chart/shape.js';
import RankedBarsHarness from './test/RankedBarsHarness.svelte';

const row = (name: string, tokens: number, share: number, others?: number): ModelRankRow => ({
  name,
  tokens,
  cost: null,
  share,
  ...(others ? { others } : {}),
});

const top = [
  row('openai-codex/gpt-6.3-astra-with-a-very-long-name', 600, 60),
  row('anthropic/claude-opus-5-5', 300, 30),
];
const rest = [row('m3', 60, 6), row('m4', 30, 3), row('m5', 10, 1)];
const other = row('Other', 100, 10, 3);

describe('RankedBars', () => {
  it('shows every name in full, with its share and value, largest first', () => {
    render(RankedBarsHarness, { top });
    const rows = screen.getAllByTestId('model-share-row');
    expect(rows).toHaveLength(2);
    const first = within(rows[0] as HTMLElement);
    expect(first.getByTestId('model-share-name')).toHaveTextContent(top[0]!.name);
    expect(first.getByText('60%')).toBeInTheDocument();
    expect(first.getByText('600 tok')).toBeInTheDocument();
    for (const name of screen.getAllByTestId('model-share-name')) {
      expect(name.className).not.toMatch(/\btruncate\b|text-ellipsis/);
      expect(name.className).toMatch(/break-words/);
    }
  });

  it('draws bars relative to the largest row', () => {
    const { container } = render(RankedBarsHarness, { top });
    const bars = [...container.querySelectorAll<HTMLElement>('[data-ui=ranked-bars] li span[style]')];
    expect(bars.map((bar) => bar.style.width)).toEqual(['100%', '50%']);
  });

  it('folds the tail into one Other row and expands the models in place', async () => {
    render(RankedBarsHarness, { top, other, rest });
    expect(screen.getAllByTestId('model-share-row')).toHaveLength(3);
    expect(screen.getAllByTestId('model-share-row')[2]).toHaveTextContent('Other');
    expect(screen.queryByText('m3')).toBeNull();

    const toggle = screen.getByTestId('model-share-toggle');
    expect(toggle).toHaveTextContent('Show 3 more models');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await fireEvent.click(toggle);

    expect(screen.getAllByTestId('model-share-row')).toHaveLength(5);
    expect(screen.getByText('m3')).toBeInTheDocument();
    expect(screen.getByText('m5')).toBeInTheDocument();
    expect(screen.queryByText('Other')).toBeNull();
    expect(toggle).toHaveTextContent('Show fewer');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    await fireEvent.click(toggle);
    expect(screen.getAllByTestId('model-share-row')).toHaveLength(3);
    expect(screen.queryByText('m3')).toBeNull();
  });

  it('has no button when nothing is folded', () => {
    render(RankedBarsHarness, { top });
    expect(screen.queryByTestId('model-share-toggle')).toBeNull();
  });
});
