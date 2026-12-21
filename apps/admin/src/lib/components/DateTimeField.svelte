<script lang="ts">
  import { DateTimePicker } from '@helm/ui';
  import { locale, t } from '$lib/i18n';
  import type { ComponentProps } from 'svelte';

  // A single local date + time (replaces the browser datetime-local input). `value` is
  // the same `YYYY-MM-DDTHH:mm` string the native input produced.
  let {
    value = $bindable(''),
    ...rest
  }: Omit<ComponentProps<typeof DateTimePicker>, 'locale' | 'labels' | 'value'> & {
    value?: string;
  } = $props();
</script>

<DateTimePicker
  {...rest}
  bind:value
  locale={$locale}
  labels={{
    placeholder: $t('Choose date and time'),
    hour: $t('Hour'),
    minute: $t('Minute'),
    apply: $t('Apply'),
    clear: $t('Clear'),
    previousMonth: $t('Previous month'),
    nextMonth: $t('Next month'),
    dialog: $t('Choose date and time'),
  }}
/>
