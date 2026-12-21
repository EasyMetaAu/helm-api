<script lang="ts">
  import { formatShare, type ModelShareRow } from '@helm/ui';
  import { PieChart, Tooltip } from 'layerchart';
  import { formatTokens, formatUsd } from '$lib/format.js';
  import { t } from '$lib/i18n';

  // Tokens by model: a donut and a legend LIST beside it (name, share, tokens) — top five
  // plus "Other", already folded by modelShareRows. The list replaces wrapping legend chips.
  let { rows }: { rows: ModelShareRow[] } = $props();
  const colors = $derived(rows.map((r) => r.color));
</script>

<!-- The @container is the OUTER box: a container query never matches the container itself,
     so the row/column switch lives on its child and answers to THIS card's width. -->
<div class="@container">
  <div class="flex flex-col gap-3 @min-[26rem]:flex-row @min-[26rem]:items-center">
    <div class="mx-auto size-40 shrink-0" data-testid="model-donut">
      <PieChart
        data={rows}
        key={(d: ModelShareRow) => d.name}
        value={(d: ModelShareRow) => d.tokens}
        innerRadius={-22}
        cRange={colors}
      >
        <svelte:fragment slot="tooltip" let:c let:cScale>
          <Tooltip.Root let:data>
            <Tooltip.List>
              <Tooltip.Item
                label={data.others
                  ? $t('Other models ({count})', { count: data.others })
                  : data.name}
                value={data.tokens}
                color={cScale?.(c(data))}
                format={formatTokens}
                valueAlign="right"
              />
              <Tooltip.Item label={$t('Cost')} valueAlign="right"
                >{formatUsd(data.cost)}</Tooltip.Item
              >
            </Tooltip.List>
          </Tooltip.Root>
        </svelte:fragment>
      </PieChart>
    </div>
    <ul
      class="flex min-w-0 flex-1 flex-col gap-2 @min-[56rem]:grid @min-[56rem]:grid-cols-2 @min-[56rem]:gap-x-8"
      data-testid="model-share-list"
    >
      {#each rows as row (row.name)}
        <li class="flex items-start gap-2 text-body" data-testid="model-share-row">
          <span class="mt-1.5 size-2.5 shrink-0 rounded-full" style:background-color={row.color}
          ></span>
          <!-- The full name, wrapping to a second line when the card is narrow. -->
          <span
            data-testid="model-share-name"
            class="min-w-0 flex-1 break-words leading-snug text-ink-strong"
            title={row.name}>{row.name}</span
          >
          <span class="w-10 shrink-0 text-right tabular-nums text-ink-muted"
            >{formatShare(row.share)}</span
          >
          <span class="w-14 shrink-0 text-right tabular-nums text-ink-body"
            >{formatTokens(row.tokens)}</span
          >
        </li>
      {/each}
    </ul>
  </div>
</div>
