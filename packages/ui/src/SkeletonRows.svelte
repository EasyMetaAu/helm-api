<script lang="ts">
  // The first load of a list: quiet grey bars in the final layout (one row per item, the same
  // card inset the table will have), so nothing jumps when the real rows arrive. It is
  // decoration: the page names the busy state once with `role="status"` text of its own.
  let {
    rows = 5,
    lines = 2,
    testid,
  }: {
    rows?: number;
    /** Bars per row: 1 for a name only, 2 for a name and a longer line under it. */
    lines?: 1 | 2;
    testid?: string;
  } = $props();
</script>

<div data-ui="skeleton-rows" data-testid={testid} aria-hidden="true" class="skeleton-rows">
  {#each Array.from({ length: rows }, (_, i) => i) as i (i)}
    <div class="skeleton-row">
      <div class="h-4 w-1/4 animate-pulse rounded bg-neutral-soft"></div>
      {#if lines === 2}
        <div class="h-4 w-3/5 animate-pulse rounded bg-neutral-soft"></div>
      {/if}
    </div>
  {/each}
</div>
