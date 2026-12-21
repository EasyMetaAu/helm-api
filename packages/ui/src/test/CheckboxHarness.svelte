<script lang="ts">
  // Test-only wrapper: proves `bind:checked` round-trips and that forms see the input.
  import { untrack } from 'svelte';
  import Checkbox from '../Checkbox.svelte';

  let {
    initial = false,
    name,
    value,
    label,
    help,
    indeterminate = false,
    disabled = false,
    onchange,
  }: {
    initial?: boolean;
    name?: string;
    value?: string;
    label?: string;
    help?: string;
    indeterminate?: boolean;
    disabled?: boolean;
    onchange?: (checked: boolean) => void;
  } = $props();

  let checked = $state(untrack(() => initial));
</script>

<form data-testid="form">
  <Checkbox
    bind:checked
    {name}
    {value}
    {label}
    {help}
    {indeterminate}
    {disabled}
    {onchange}
    data-testid="cb"
  />
</form>
<output data-testid="bound">{checked ? 'on' : 'off'}</output>
