<script lang="ts">
  import type { Snippet } from 'svelte';
  import Sheet from './Sheet.svelte';

  // ONE row above a list: filters (search, segmented, selects) on the left, the count or
  // actions on the right. When the row is too narrow for the filters (a phone), they move
  // into a "Filters" sheet behind one button and only the right-hand part stays inline.
  // The URL binding stays in each page's own filter module; this only lays the row out.
  //
  // The filters snippet gets one argument: `true` while it is drawn inside the sheet, so a
  // page can swap a popover (fine in a row) for plain fields (a popover inside a sheet is
  // clumsy).
  //
  // `collapse="auto"` measures the toolbar itself (not the viewport): under 40rem it
  // collapses. `always` / `never` are for tests and for pages that know better.
  let {
    start,
    end,
    collapse = 'auto',
    activeCount,
    filtersLabel = 'Filters',
    closeLabel = 'Close',
    testid,
  }: {
    start: Snippet<[boolean]>;
    end?: Snippet;
    collapse?: 'auto' | 'never' | 'always';
    /** How many filters are applied; shown on the collapsed button. */
    activeCount?: number;
    filtersLabel?: string;
    closeLabel?: string;
    testid?: string;
  } = $props();

  const NARROW_PX = 640;

  let width = $state(0);
  let sheetOpen = $state(false);

  const collapsed = $derived(
    collapse === 'always' || (collapse === 'auto' && width > 0 && width < NARROW_PX),
  );
</script>

<div
  data-ui="toolbar"
  data-testid={testid}
  class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2"
  bind:clientWidth={width}
>
  <div class="flex min-w-0 flex-1 flex-wrap items-center gap-3">
    {#if collapsed}
      <button type="button" class="btn-secondary" onclick={() => (sheetOpen = true)}>
        {filtersLabel}
        {#if activeCount}
          <span class="badge-neutral tabular-nums">{activeCount}</span>
        {/if}
      </button>
    {:else}
      {@render start(false)}
    {/if}
  </div>
  {#if end}
    <div class="flex shrink-0 items-center gap-3 text-body text-ink-muted">{@render end()}</div>
  {/if}
</div>

{#if collapsed && sheetOpen}
  <Sheet label={filtersLabel} {closeLabel} onclose={() => (sheetOpen = false)}>
    <div class="flex flex-col gap-4 pt-2 pb-4">{@render start(true)}</div>
  </Sheet>
{/if}
