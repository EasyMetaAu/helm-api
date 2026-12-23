<script lang="ts">
  import FactGrid from '../FactGrid.svelte';

  let {
    layout = 'grid',
    min,
    alignLabels,
    items,
  }: {
    layout?: 'grid' | 'rows';
    min?: string;
    alignLabels?: boolean;
    items?: Array<{
      label: string;
      value?: string | number | null;
      mono?: boolean;
      whole?: boolean;
      shorten?: boolean;
      emphasis?: boolean;
      copy?: boolean;
      href?: string;
      title?: string;
      testid?: string;
      valueTestid?: string;
      withContent?: boolean;
    }>;
  } = $props();

  type Input = NonNullable<typeof items>[number];
  const defaults: Input[] = [
    { label: 'Model', value: 'gpt-6.3-astra', testid: 'fact-model' },
    { label: 'Empty', value: '' },
    { label: 'Missing', value: null },
    { label: 'Zero', value: 0, testid: 'fact-zero' },
  ];
</script>

{#snippet rich()}<strong data-testid="rich">Custom</strong>{/snippet}

<FactGrid
  {layout}
  {min}
  {alignLabels}
  copyLabel="Copy"
  testid="facts-under-test"
  items={(items ?? defaults).map(({ withContent, ...item }) =>
    withContent ? { ...item, content: rich } : item,
  )}
/>
