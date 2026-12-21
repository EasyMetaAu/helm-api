<script lang="ts">
  import type { Snippet } from 'svelte';
  import { FactGrid } from '@helm/ui';
  import type { TokenUsageView } from '$lib/api/request-trail.js';
  import { formatTokens } from '$lib/format.js';
  import { t } from '$lib/i18n';

  // Full token breakdown for one request (detail page). Read-only: renders exactly the
  // counts the backend recorded — null leaves render as '—' (not measured), distinct from
  // a measured 0. The detail page leads with input and output tokens in its hero band, so
  // it passes `skip` to keep each number in one place.
  // `children` (throughput facts) continue the same group under the token grid.
  let {
    usage,
    skip = [],
    children,
  }: { usage: TokenUsageView; skip?: Array<'input' | 'output'>; children?: Snippet } = $props();

  const fmt = formatTokens;

  const items = $derived(
    [
      {
        id: 'input',
        label: $t('Input tokens'),
        value: fmt(usage.input),
        valueTestid: 'tokens-input',
      },
      {
        id: 'output',
        label: $t('Output tokens'),
        value: fmt(usage.output),
        valueTestid: 'tokens-output',
      },
      {
        id: 'cached',
        label: $t('Cached tokens'),
        value: fmt(usage.cached),
        valueTestid: 'tokens-cached',
      },
      {
        id: 'non-cached',
        label: $t('Non-cached tokens'),
        value: fmt(usage.nonCached),
        valueTestid: 'tokens-non-cached',
      },
      {
        id: 'cache-write',
        label: $t('Cache write tokens'),
        value: fmt(usage.cacheCreation),
        valueTestid: 'tokens-cache-write',
      },
      {
        id: 'total',
        label: $t('Total tokens'),
        value: fmt(usage.total),
        valueTestid: 'tokens-total',
      },
    ].filter((item) => !(skip as string[]).includes(item.id)),
  );
</script>

<div class="flex flex-col gap-1">
  <div class="flex flex-wrap items-baseline gap-x-3">
    <h3 class="text-heading font-semibold text-ink">{$t('Usage')}</h3>
    {#if usage.measurement !== 'unknown'}
      <span data-testid="usage-measurement" class="text-caption text-ink-muted">
        {usage.measurement === 'estimated_partial'
          ? `≈ ${$t('Estimated from a partial stream.')}`
          : $t('Provider-reported usage')}
      </span>
    {/if}
  </div>
  <FactGrid {items} min="13rem" testid="token-usage" />
  {@render children?.()}
</div>
