<script lang="ts">
  import Panel from '../Panel.svelte';

  let {
    tone = 'default',
    padding = 'md',
    href,
    nested = false,
  }: {
    tone?: 'default' | 'info' | 'warn' | 'danger';
    padding?: 'md' | 'none';
    href?: string;
    nested?: boolean;
  } = $props();
</script>

<Panel {tone} {padding} {href} testid="panel-under-test">
  <p data-testid="panel-child">Inside</p>
  {#if nested}
    <Panel testid="panel-inner"><span>Nested</span></Panel>
  {/if}
</Panel>
