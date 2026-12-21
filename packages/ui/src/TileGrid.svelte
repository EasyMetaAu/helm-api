<script lang="ts">
  import type { Snippet } from 'svelte';

  // A grid of EQUAL tiles for uniform repeated items (provider cards, client choosers,
  // scope pills). Equal tracks and one gap, so there is no span and no ragged edge.
  // `max` caps the number of columns, which keeps tiles from stretching on an ultrawide.
  let {
    min = '18rem',
    max,
    testid,
    children,
  }: {
    min?: string;
    max?: number;
    testid?: string;
    children: Snippet;
  } = $props();
</script>

<div
  data-ui="tile-grid"
  data-testid={testid}
  class="tile-grid"
  style:--tile-min={min}
  style:--tile-max={max}
>
  {@render children()}
</div>
