<script lang="ts">
  import Card from '../Card.svelte';
  import CardGrid from '../CardGrid.svelte';

  let {
    title = 'Quota',
    meta,
    span,
    withActions = false,
    withFooter = false,
    padding = 'md',
    grid = false,
    gridLabel,
    gridMeta,
    fit = false,
    region,
  }: {
    region?: string;
    gridLabel?: string;
    gridMeta?: string;
    title?: string;
    meta?: string;
    span?: { base?: number; md?: number; lg?: number; xl?: number; xxl?: number };
    withActions?: boolean;
    withFooter?: boolean;
    padding?: 'md' | 'none';
    grid?: boolean;
    fit?: boolean;
  } = $props();
</script>

{#snippet actions()}<button type="button" data-testid="card-action">Edit</button>{/snippet}
{#snippet footer()}<span data-testid="card-footer-body">Updated now</span>{/snippet}

{#snippet card()}
  <Card
    {title}
    {meta}
    {span}
    {padding}
    {fit}
    {region}
    actions={withActions ? actions : undefined}
    footer={withFooter ? footer : undefined}
    testid="card-under-test"
  >
    <p data-testid="card-body">Body</p>
  </Card>
{/snippet}

{#if grid}
  <CardGrid
    testid="grid-under-test"
    label={gridLabel}
    meta={gridMeta}
    metaTestid="grid-meta"
    note="A short note about the group."
  >
    {@render card()}
  </CardGrid>
{:else}
  {@render card()}
{/if}
