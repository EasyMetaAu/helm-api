<script lang="ts">
  import TileGrid from '../TileGrid.svelte';

  let { min, max }: { min?: string; max?: number } = $props();
</script>

<TileGrid {min} {max} testid="tiles-under-test">
  <div data-testid="tile">One</div>
  <div data-testid="tile">Two</div>
  <div data-testid="tile">Three</div>
</TileGrid>
