<script lang="ts">
  import { untrack } from 'svelte';
  import Segmented from '../Segmented.svelte';

  let { initial = '' }: { initial?: string } = $props();
  let value = $state(untrack(() => initial));
</script>

<Segmented
  bind:value
  label="Result"
  options={[
    { value: '', label: 'All', testid: 'seg-all' },
    { value: 'ok', label: 'OK' },
    { value: 'error', label: 'Failed' },
  ]}
/>
<output data-testid="bound">{value || 'all'}</output>
