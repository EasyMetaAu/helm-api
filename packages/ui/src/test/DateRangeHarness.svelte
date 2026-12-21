<script lang="ts">
  import { untrack } from 'svelte';
  import DateRangePicker from '../DateRangePicker.svelte';

  let {
    initialStart = '',
    initialEnd = '',
    max,
    onapply,
    onclear,
  }: {
    initialStart?: string;
    initialEnd?: string;
    max?: string;
    onapply?: (start: string, end: string) => void;
    onclear?: () => void;
  } = $props();

  let start = $state(untrack(() => initialStart));
  let end = $state(untrack(() => initialEnd));
  const active = $derived(Boolean(initialStart && initialEnd));
</script>

<div style="overflow: hidden; height: 20px;" data-testid="clip">
  <DateRangePicker
    bind:start
    bind:end
    {active}
    {max}
    {onapply}
    {onclear}
    locale="en"
    labels={{
      placeholder: 'Custom range',
      from: 'From',
      to: 'To',
      apply: 'Apply',
      clear: 'Clear',
      previousMonth: 'Previous month',
      nextMonth: 'Next month',
      dialog: 'Choose dates',
    }}
    data-testid="range"
  />
</div>
<output data-testid="bound">{start}|{end}</output>
