<script lang="ts">
  // Test-only wrapper: proves `bind:value` round-trips and that a form submit sees the
  // hidden input. Rendered inside an overflow:hidden box to prove the listbox escapes it.
  import { untrack } from 'svelte';
  import Select from '../Select.svelte';
  import type { SelectItem } from '../select.js';

  let {
    options,
    initial = '',
    name,
    onchange,
    disabled = false,
    fullWidth = false,
    placeholder,
  }: {
    options: SelectItem<string>[];
    initial?: string;
    name?: string;
    onchange?: (value: string) => void;
    disabled?: boolean;
    fullWidth?: boolean;
    placeholder?: string;
  } = $props();

  let value = $state(untrack(() => initial));
</script>

<div style="overflow: hidden; height: 20px; width: 120px;" data-testid="clip">
  <form data-testid="form">
    <label for="sel-1">Lane</label>
    <Select
      id="sel-1"
      bind:value
      {options}
      {name}
      {onchange}
      {disabled}
      {fullWidth}
      {placeholder}
      data-testid="lane-select"
    />
  </form>
</div>
<output data-testid="bound">{value}</output>
