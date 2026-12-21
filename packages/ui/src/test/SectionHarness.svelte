<script lang="ts">
  import Section from '../Section.svelte';

  let {
    level = 2,
    count,
    description,
    divider = false,
    withActions = false,
    id,
  }: {
    level?: 2 | 3;
    count?: number;
    description?: string;
    divider?: boolean;
    withActions?: boolean;
    id?: string;
  } = $props();
</script>

{#snippet actions()}<button type="button">Add</button>{/snippet}

<Section
  title="Facts"
  {level}
  {count}
  {description}
  {divider}
  {id}
  testid="section-under-test"
  actions={withActions ? actions : undefined}
>
  <p data-testid="section-child">Body</p>
</Section>
