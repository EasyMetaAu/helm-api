import { render } from '@testing-library/svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelRankRow } from '@helm/ui';
import ModelDonut from './ModelDonut.svelte';

// LayerChart touches browser-only APIs; the stub records what the donut hands to PieChart.
const drawn = vi.hoisted(() => [] as Array<{ data: unknown[]; cRange: string[] }>);
vi.mock('layerchart', () => ({
  PieChart: (_anchor: unknown, props: { data: unknown[]; cRange: string[] }) => {
    drawn.push({ data: props.data, cRange: props.cRange });
  },
  Tooltip: {},
}));

const rows: ModelRankRow[] = [
  { name: 'openai-codex/gpt-6.3-astra', tokens: 1700, cost: 1, share: 60, color: 'var(--chart-1)' },
  { name: 'anthropic/claude-sonnet', tokens: 800, cost: 1, share: 30, color: 'var(--chart-2)' },
  { name: 'Other', tokens: 200, cost: 1, share: 10, color: 'var(--chart-other)', others: 3 },
];

describe('model donut', () => {
  beforeEach(() => {
    drawn.length = 0;
  });

  it('draws one slice per row, in the colour the list gives that row', () => {
    render(ModelDonut, { rows });
    const last = drawn.at(-1);
    expect(last?.data).toHaveLength(rows.length);
    expect(last?.cRange).toEqual(rows.map((r) => r.color));
  });
});
