<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { RangePreset } from '../lib/range.js';
  import DayRangePicker from './DayRangePicker.svelte';
  import RangeFilter from './RangeFilter.svelte';

  // The time-window control shared by the Overview and the request list: preset chips plus
  // one custom day-range button. A valid custom range overrides (and dims) the presets.
  // Stateless about the URL — the page owns it and handles the three callbacks.
  let {
    range,
    start = $bindable(''),
    end = $bindable(''),
    active,
    max,
    onselect,
    onapply,
    onclear,
    trailing,
    variant = 'chips',
    class: className = '',
  }: {
    /** `segmented` is the canvas-page look: one grey track with a sliding thumb. */
    variant?: 'chips' | 'segmented';
    /** The active range key; any key the app knows, a preset highlights its chip. */
    range: string;
    start?: string;
    end?: string;
    /** A custom day range is applied. */
    active: boolean;
    /** Latest selectable day (YYYY-MM-DD). */
    max: string;
    onselect: (next: RangePreset) => void;
    onapply: () => void;
    onclear: () => void;
    /** Sits at the end of the row and never scrolls away (the refresh control). */
    trailing?: Snippet;
    class?: string;
  } = $props();
</script>

<!-- On a phone the presets and the custom range are ONE row that scrolls sideways (no wrap),
     and `trailing` (the refresh control) stays pinned at its end. From `sm` up the chips wrap. -->
<div class="flex w-full min-w-0 items-center gap-2 sm:w-auto {className}">
  <div
    class="flex min-w-0 flex-1 flex-nowrap items-center gap-2 overflow-x-auto py-1 sm:flex-none sm:flex-wrap sm:overflow-visible"
  >
    <div class="shrink-0" class:opacity-50={active}>
      <RangeFilter value={range} onChange={onselect} {variant} />
    </div>
    <DayRangePicker class="shrink-0" bind:start bind:end {active} {max} {onapply} {onclear} />
  </div>
  {#if trailing}
    <div class="shrink-0">{@render trailing()}</div>
  {/if}
</div>
