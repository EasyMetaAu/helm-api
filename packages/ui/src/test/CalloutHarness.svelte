<script lang="ts">
  import Callout from '../Callout.svelte';

  let {
    tone = 'info',
    title,
    withIcon = false,
    withActions = false,
  }: {
    tone?: 'info' | 'warn' | 'danger' | 'success';
    title?: string;
    withIcon?: boolean;
    withActions?: boolean;
  } = $props();
</script>

{#snippet icon()}<svg data-testid="callout-icon"></svg>{/snippet}
{#snippet actions()}<button type="button">Fix it</button>{/snippet}

<Callout
  {tone}
  {title}
  icon={withIcon ? icon : undefined}
  actions={withActions ? actions : undefined}
  testid="callout-under-test"
>
  Something needs attention.
</Callout>
