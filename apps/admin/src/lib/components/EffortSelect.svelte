<script lang="ts">
  import { Select, type SelectOption } from '@helm/ui';
  import { REASONING_EFFORTS } from '$lib/api/lanes.js';
  import { t } from '$lib/i18n';
  import { enumLabel } from '$lib/format/enum-labels.js';
  import type { ComponentProps } from 'svelte';

  // Reasoning-effort picker shared by the lane editor, policy rows and key caps. The
  // stored values (none … max) never show: each tier has a plain-language label.
  // `leading` is the extra first option that means "no value" (client decides / no cap).
  let {
    value = $bindable(''),
    leading,
    ...rest
  }: Omit<ComponentProps<typeof Select<string>>, 'options' | 'value'> & {
    value?: string;
    leading: SelectOption<string>;
  } = $props();

  const options = $derived<SelectOption<string>[]>([
    leading,
    ...REASONING_EFFORTS.map((effort) => ({
      value: effort,
      label: $t(enumLabel('effort', effort)),
    })),
  ]);
</script>

<Select {...rest} bind:value {options} />
