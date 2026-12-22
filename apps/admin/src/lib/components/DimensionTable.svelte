<script lang="ts">
  import type { RuleDimension } from '$lib/api/classifier.js';
  import { t } from '$lib/i18n';

  // READ-ONLY scoring dimensions. Dimensions/weights are DATA in classifier.yaml; tuning
  // them risks skewing classification, so the UI shows them but offers NO edit controls —
  // the MVP path for weight changes is editing the YAML and restarting (docs/11). Nothing
  // inside the groups is an input, select, textarea or button.
  //
  // Two compact groups side by side, "Raises complexity" (weight > 0) and "Lowers
  // complexity" (weight < 0), each name + weight, so the weight sits next to its name
  // instead of a whole table width away. A group over `limit` rows shows its first `limit`
  // and one labelled button (outside the groups) expands the rest in place.
  let { dimensions, limit = 12 }: { dimensions: RuleDimension[]; limit?: number } = $props();

  let showAll = $state(false);

  const groups = $derived(
    [
      { key: 'up', glyph: '↑', title: $t('Raises complexity') },
      { key: 'down', glyph: '↓', title: $t('Lowers complexity') },
      { key: 'neutral', glyph: '·', title: $t('No effect') },
    ]
      .map((group) => ({
        ...group,
        all: dimensions.filter((dim) => dim.direction === group.key),
      }))
      .filter((group) => group.all.length > 0),
  );
  const foldable = $derived(groups.some((group) => group.all.length > limit));
</script>

<div class="grid grid-cols-1 gap-x-10 gap-y-6 @4xl:grid-cols-2" data-testid="dimension-table">
  {#each groups as group (group.key)}
    {@const rows = showAll ? group.all : group.all.slice(0, limit)}
    <section class="min-w-0 max-w-md" data-testid="dimension-group-{group.key}">
      <h4
        class="flex items-baseline gap-2 border-b border-border-hair pb-2 text-body font-medium text-ink-strong"
      >
        <span class="tabular-nums text-ink-muted" aria-hidden="true">{group.glyph}</span>
        {group.title}
        <span class="text-caption font-normal text-ink-muted"
          >{group.all.length === 1
            ? $t('1 dimension')
            : $t('{count} dimensions', { count: group.all.length })}</span
        >
      </h4>
      <table class="w-full text-body">
        <thead class="sr-only">
          <tr>
            <th scope="col">{$t('Dimension')}</th>
            <th scope="col">{$t('Weight')}</th>
          </tr>
        </thead>
        <tbody>
          {#each rows as dim (dim.name)}
            <tr class="border-b border-border-hair last:border-b-0" data-testid="dimension-row">
              <td class="py-2 pr-4 font-mono whitespace-nowrap text-ink-strong">{dim.name}</td>
              <td class="py-2 text-right tabular-nums text-ink-body">{dim.weight}</td>
            </tr>
          {/each}
        </tbody>
      </table>
    </section>
  {/each}
</div>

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
