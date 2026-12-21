<script lang="ts">
  // Test-only wrapper around Popover: a trigger button plus a panel with two controls.
  import Popover from '../Popover.svelte';

  let { onopenchange }: { onopenchange?: (open: boolean) => void } = $props();
  let open = $state(false);
  $effect(() => onopenchange?.(open));
</script>

<button type="button">Outside</button>
<Popover bind:open label="Account menu">
  {#snippet trigger(props)}
    <button type="button" {...props}>Open menu</button>
  {/snippet}
  <button type="button">First item</button>
  <button type="button">Second item</button>
</Popover>
