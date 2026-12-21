<script lang="ts">
  import { untrack } from 'svelte';
  import DateTimePicker from '../DateTimePicker.svelte';

  let {
    initial = '',
    max,
    required = false,
    onchange,
  }: {
    initial?: string;
    max?: string;
    required?: boolean;
    onchange?: (value: string) => void;
  } = $props();

  let value = $state(untrack(() => initial));
</script>

<form data-testid="form">
  <div style="overflow: hidden; height: 20px;" data-testid="clip">
    <DateTimePicker
      bind:value
      {max}
      {required}
      {onchange}
      name="anchor"
      locale="en"
      aria-label="Cycle start"
      data-testid="dt"
    />
  </div>
</form>
<output data-testid="bound">{value}</output>
