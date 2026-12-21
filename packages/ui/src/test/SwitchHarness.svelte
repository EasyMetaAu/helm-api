<script lang="ts">
  import { untrack } from 'svelte';
  import Switch from '../Switch.svelte';

  let { initial = false, disabled = false }: { initial?: boolean; disabled?: boolean } = $props();
  let checked = $state(untrack(() => initial));
</script>

<Switch bind:checked label="Enabled" {disabled} />
<output data-testid="bound">{checked ? 'on' : 'off'}</output>
