<script lang="ts">
  import { DataTable, type DataColumn } from '@helm/ui';
  import type { RuleDimension } from '$lib/api/classifier.js';
  import { t } from '$lib/i18n';

  // READ-ONLY scoring-dimension table. Dimensions/weights are DATA in
  // classifier.yaml; tuning them risks skewing classification, so the UI shows
  // them but offers NO edit controls — the MVP path for weight changes is editing
  // the YAML and restarting (docs/11). The table itself renders no input/select/
  // textarea/button.
  //
  // A long list shows its first `limit` rows and a labelled button for the rest, which
  // expands in place (a list over 12 items is the one thing allowed to fold).
  let { dimensions, limit = 12 }: { dimensions: RuleDimension[]; limit?: number } = $props();

  let showAll = $state(false);
  const rows = $derived(showAll ? dimensions : dimensions.slice(0, limit));
  const foldable = $derived(dimensions.length > limit);

  const columns = $derived<DataColumn[]>([
    { id: 'name', header: $t('Dimension'), primary: true },
    { id: 'weight', header: $t('Weight'), width: '8rem' },
    { id: 'direction', header: $t('Direction'), width: '12rem' },
  ]);

  const arrow = (d: RuleDimension['direction']) => (d === 'up' ? '↑' : d === 'down' ? '↓' : '·');
</script>

<DataTable
  {columns}
  {rows}
  rowKey={(dim) => dim.name}
  rowTestid={() => 'dimension-row'}
  testid="dimension-table"
  stackBelow="compact"
>
  {#snippet cell(dim, column)}
    {#if column.id === 'name'}
      <span class="whitespace-nowrap font-mono text-ink-strong">{dim.name}</span>
    {:else if column.id === 'weight'}
      <span class="tabular-nums text-ink-body">{dim.weight}</span>
    {:else}
      <span class="text-ink-body">
        <span aria-hidden="true">{arrow(dim.direction)}</span>
        {$t(dim.direction)}
      </span>
    {/if}
  {/snippet}
</DataTable>

{#if foldable}
  <div>
    <button
      type="button"
      class="btn-secondary"
      data-testid="dimensions-toggle"
      aria-expanded={showAll}
      onclick={() => (showAll = !showAll)}
    >
      {showAll ? $t('Collapse') : $t('Show all {count} dimensions', { count: dimensions.length })}
    </button>
  </div>
{/if}
