<script lang="ts">
  // Test-only wrapper: feeds PageHeader its snippet slots.
  import PageHeader from '../PageHeader.svelte';

  let {
    description,
    withMeta = false,
    withActions = false,
    withExtra = false,
  }: {
    description?: string;
    withMeta?: boolean;
    withActions?: boolean;
    withExtra?: boolean;
  } = $props();
</script>

{#snippet extra()}<button type="button">What is this?</button>{/snippet}
{#snippet meta()}<span>Updated just now</span>{/snippet}
{#snippet secondary()}<button type="button">Refresh</button>{/snippet}
{#snippet primary()}<button type="button">New key</button>{/snippet}

<PageHeader
  title="API Keys"
  {description}
  titleExtra={withExtra ? extra : undefined}
  meta={withMeta ? meta : undefined}
  secondary={withActions ? secondary : undefined}
  primary={withActions ? primary : undefined}
/>
