<script lang="ts">
  import RankedBars from '../RankedBars.svelte';
  import type { ModelRankRow } from '../chart/shape.js';

  let {
    top,
    other = null,
    rest = [],
  }: { top: ModelRankRow[]; other?: ModelRankRow | null; rest?: ModelRankRow[] } = $props();
</script>

<RankedBars
  {top}
  {other}
  {rest}
  format={(n) => `${n} tok`}
  expandLabel="Show 3 more models"
  collapseLabel="Show fewer"
  label="Tokens by model"
  testid="model-share"
/>
