<script lang="ts">
  // Test-only wrapper: a Sheet that can be opened and closed by its parent.
  import Sheet from '../Sheet.svelte';

  let open = $state(true);
</script>

<button type="button" onclick={() => (open = true)}>Show sheet</button>
{#if open}
  <Sheet label="More" closeLabel="Close" onclose={() => (open = false)}>
    <a href="/keys">API Keys</a>
  </Sheet>
{/if}
