<script lang="ts">
  import ModelShare from '../ModelShare.svelte';
  import type { ModelRankRow } from '../chart/shape.js';

  let {
    top,
    other = null,
    rest = [],
  }: { top: ModelRankRow[]; other?: ModelRankRow | null; rest?: ModelRankRow[] } = $props();
</script>

<ModelShare
  {top}
  {other}
  {rest}
  format={(n) => `${n} tok`}
  expandLabel="Show more models"
  collapseLabel="Show fewer"
  label="Tokens by model"
>
  {#snippet donut(rows)}
    <ul data-testid="fake-donut">
      {#each rows as row (row.name)}
        <li data-testid="fake-slice" data-name={row.name} style:background-color={row.color}></li>
      {/each}
    </ul>
  {/snippet}
</ModelShare>
