<script lang="ts">
  import DateRangePicker from '../DateRangePicker.svelte';
  import { locale, t } from '../lib/env.js';
  import type { ComponentProps } from 'svelte';

  // The custom From/To day range used by the dashboard, the request list and key
  // detail: ONE trigger that opens a calendar popover (replaces two native date inputs +
  // Apply/Clear buttons). `start`/`end` are local days as YYYY-MM-DD, exactly what the
  // pages keep in the URL.
  let {
    start = $bindable(''),
    end = $bindable(''),
    ...rest
  }: Omit<ComponentProps<typeof DateRangePicker>, 'locale' | 'labels' | 'start' | 'end'> & {
    start?: string;
    end?: string;
  } = $props();
</script>

<DateRangePicker
  data-testid="range-custom"
  {...rest}
  bind:start
  bind:end
  locale={$locale}
  labels={{
    placeholder: $t('Custom range'),
    from: $t('From'),
    to: $t('To'),
    apply: $t('Apply'),
    clear: $t('Clear'),
    previousMonth: $t('Previous month'),
    nextMonth: $t('Next month'),
    dialog: $t('Choose dates'),
  }}
/>
