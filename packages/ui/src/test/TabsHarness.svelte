<script lang="ts">
  import Tabs from '../Tabs.svelte';

  let { param, onselect }: { param?: string; onselect?: (id: string) => void } = $props();
  let active = $state('overview');
</script>

<Tabs
  label="Views"
  items={[
    { id: 'overview', label: 'Overview' },
    { id: 'usage', label: 'Usage', count: 12 },
    { id: 'memory', label: 'Memory', testid: 'tab-memory-custom' },
  ]}
  {active}
  {param}
  testid="tabs-under-test"
  onselect={(id) => {
    active = id;
    onselect?.(id);
  }}
/>
<output data-testid="active">{active}</output>
