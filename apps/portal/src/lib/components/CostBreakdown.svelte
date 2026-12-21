<script lang="ts">
  import { FactGrid } from '@helm/ui';
  import { formatUsd } from '$lib/format.js';
  import type { RequestDetail } from '$lib/api/request-trail.js';
  import { t } from '$lib/i18n';

  // Cost breakdown for one request (docs/07 "cost breakdown, including eval's own cost").
  // Read-only: renders exactly the figures the backend recorded — no re-computation.
  let {
    cost,
    measurement = 'reported',
    apiEquivalent = false,
  }: {
    cost: RequestDetail['cost_breakdown'];
    measurement?: RequestDetail['usage']['measurement'];
    apiEquivalent?: boolean;
  } = $props();

  // Adaptive precision so sub-cent relay costs (~$0.0000244) stay visible instead
  // of collapsing to $0.0000; null components render as "—" (not measured).
  const usd = formatUsd;

  function completionUsd(value: number | null): string {
    const rendered = usd(value);
    return value !== null && measurement === 'estimated_partial' ? `≈${rendered}` : rendered;
  }

  const items = $derived([
    { label: $t('Routing'), value: usd(cost.routing_usd), valueTestid: 'cost-routing' },
    { label: $t('Eval (self-cost)'), value: usd(cost.eval_usd), valueTestid: 'cost-eval' },
    {
      label: $t('Completion'),
      value: completionUsd(cost.completion_usd),
      valueTestid: 'cost-completion',
    },
    {
      label: $t('Total'),
      value: completionUsd(cost.total_usd),
      valueTestid: 'cost-total',
      emphasis: true,
    },
  ]);
</script>

<div class="flex flex-col gap-1">
  <div class="flex flex-wrap items-baseline gap-x-3">
    <h3 class="text-heading font-semibold text-ink">{$t('Cost')}</h3>
    {#if measurement === 'estimated_partial'}
      <span data-testid="cost-measurement" class="text-caption text-ink-muted">
        {apiEquivalent
          ? $t('API-equivalent estimate; subscription has no per-request charge')
          : $t('Estimated from a partial stream.')}
      </span>
    {/if}
  </div>
  <FactGrid {items} min="13rem" testid="cost-breakdown" />
</div>
