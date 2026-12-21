<script lang="ts">
  import type { RangeKey } from '$lib/requests-filters.js';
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
    class: className = '',
  }: {
    range: RangeKey;
    start?: string;
    end?: string;
    /** A custom day range is applied. */
    active: boolean;
    /** Latest selectable day (YYYY-MM-DD). */
    max: string;
    onselect: (next: RangeKey) => void;
    onapply: () => void;
    onclear: () => void;
    class?: string;
  } = $props();
</script>

<div class="flex min-w-0 flex-wrap items-center gap-2 {className}">
  <div class="min-w-0 max-w-full" class:opacity-50={active}>
    <RangeFilter value={range} onChange={onselect} />
  </div>
  <DayRangePicker bind:start bind:end {active} {max} {onapply} {onclear} />
</div>
