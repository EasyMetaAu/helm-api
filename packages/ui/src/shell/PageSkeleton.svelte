<script lang="ts">
  import { registerCanvasPage } from '../canvas.js';

  // Loading placeholder shown in the content area during a page-to-page navigation
  // that outlasts the shell's grace delay. Pure presentation — no text, no data,
  // no i18n (aria-hidden). The global shell (sidebar + header) stays put, so only
  // this inner region swaps. v3: the same grey canvas and white cards the pages are
  // built from (it registers the canvas so the area does not flash white), in three
  // coarse shapes so the swap is not jarring without per-page bespoke skeletons.
  let { variant = 'list' }: { variant?: 'list' | 'detail' | 'dashboard' } = $props();

  $effect(() => registerCanvasPage());

  const rows = Array.from({ length: 8 }, (_, i) => i);
  const cards = Array.from({ length: 4 }, (_, i) => i);
</script>

<div class="w-full px-4 py-6 md:px-8" data-testid="page-skeleton" aria-hidden="true">
  <!-- Title block — common to every page -->
  <div class="mb-6 space-y-2">
    <div class="h-6 w-48 animate-pulse rounded bg-border"></div>
    <div class="h-3 w-72 animate-pulse rounded bg-border-hair"></div>
  </div>

  {#if variant === 'dashboard'}
    <div class="mb-4 grid grid-cols-2 gap-4 md:grid-cols-4">
      {#each cards as i (i)}
        <div class="skeleton-card h-24"></div>
      {/each}
    </div>
    <div class="skeleton-card h-72"></div>
  {:else if variant === 'detail'}
    <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
      {#each cards as i (i)}
        <div class="skeleton-card h-40"></div>
      {/each}
    </div>
  {:else}
    <!-- list: filter bar + one card of table rows -->
    <div class="skeleton-card flex flex-col gap-4">
      <div class="flex flex-wrap gap-2">
        {#each cards as i (i)}
          <div class="h-9 w-28 animate-pulse rounded bg-canvas"></div>
        {/each}
      </div>
      <div class="space-y-2">
        {#each rows as i (i)}
          <div class="h-10 animate-pulse rounded bg-canvas"></div>
        {/each}
      </div>
    </div>
  {/if}
</div>

<style>
  .skeleton-card {
    border-radius: 0.875rem;
    border: 1px solid var(--color-border-frame);
    background: var(--color-surface);
    padding: 1.25rem;
  }
</style>
