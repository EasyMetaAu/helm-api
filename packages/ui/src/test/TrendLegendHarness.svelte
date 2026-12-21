<script lang="ts">
  import TrendLegend from '../TrendLegend.svelte';
</script>

<TrendLegend
  items={[
    { label: 'Input', color: 'var(--chart-1)' },
    { label: 'Cached', color: 'var(--chart-3)', dashed: true },
    { label: 'Output', color: 'var(--chart-2)' },
  ]}
/>
