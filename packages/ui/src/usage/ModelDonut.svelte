<script lang="ts">
  import type { ModelRankRow } from '../chart/shape.js';
  import { PieChart, Tooltip } from 'layerchart';
  import { formatTokens, formatUsd } from '../lib/format.js';
  import { t } from '../lib/env.js';

  // The donut half of "Tokens by model". It draws exactly the rows the ranked list beside it
  // shows (top models plus "Other"), each slice in its row's own colour. The list is the legend,
  // so there is no built-in LayerChart legend here (it overlaps the chart). Hover or focus a
  // slice for its tokens and cost. The parent sets the size; the chart fills it.
  let { rows }: { rows: ModelRankRow[] } = $props();
  const colors = $derived(rows.map((r) => r.color ?? 'var(--chart-other)'));
</script>

<PieChart
  data={rows}
  key={(d: ModelRankRow) => d.name}
  value={(d: ModelRankRow) => d.tokens}
  innerRadius={-34}
  cRange={colors}
>
  <svelte:fragment slot="tooltip" let:c let:cScale>
    <!-- Not contained to the donut: the card is only as wide as the ring, so a long model name
         would be flipped to the left and cut off at the page edge. It opens beside the pointer
         and may overlap the list, like any tooltip. -->
    <Tooltip.Root let:data contained={false}>
      <Tooltip.List>
        <Tooltip.Item
          label={data.others ? $t('Other models ({count})', { count: data.others }) : data.name}
          value={data.tokens}
          color={cScale?.(c(data))}
          format={formatTokens}
          valueAlign="right"
        />
        <Tooltip.Item label={$t('Cost')} valueAlign="right">{formatUsd(data.cost)}</Tooltip.Item>
      </Tooltip.List>
    </Tooltip.Root>
  </svelte:fragment>
</PieChart>
