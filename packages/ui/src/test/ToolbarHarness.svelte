<script lang="ts">
  import Toolbar from '../Toolbar.svelte';

  let {
    collapse = 'never',
    activeCount,
  }: { collapse?: 'auto' | 'never' | 'always'; activeCount?: number } = $props();
</script>

{#snippet start(collapsed: boolean)}
  <span hidden data-testid="collapsed-flag">{collapsed ? 'sheet' : 'row'}</span>
  <input aria-label="Search" data-testid="search" />
  <button type="button">Status</button>
{/snippet}
{#snippet end()}<span data-testid="total">24 keys</span>{/snippet}

<Toolbar
  {start}
  {end}
  {collapse}
  {activeCount}
  filtersLabel="Filters"
  closeLabel="Close"
  testid="toolbar-under-test"
/>
