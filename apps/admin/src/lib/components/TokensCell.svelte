<script lang="ts">
  import type { TokenUsageView } from '$lib/api/requests.js';
  import { tooltip } from '@helm/ui';
  import { formatTokens } from '$lib/format.js';
  import { t } from '$lib/i18n';

  // Compact per-request token cell for the request list views (homepage recent +
  // /requests). Read-only (Principle 1): renders the recorded `usage`, never
  // recomputes counts. The wide table only has room for the two headline numbers
  // (↑ input / ↓ output) plus a cached sub-line; the FULL split (incl. non-cached)
  // rides the hover title and the detail page's Token-usage card.
  // `compact` (the two-line request rows): the headline numbers only; the cached share
  // and the full split move into an instant tooltip instead of a second line.
  let { usage, compact = false }: { usage: TokenUsageView; compact?: boolean } = $props();

  // "Measured at all?" — a legacy/un-stamped record has every leaf null, so the
  // cell collapses to a single '—' (distinct from a measured 0, which shows "0").
  const measured = $derived(
    usage.input !== null ||
      usage.output !== null ||
      usage.cached !== null ||
      usage.cacheCreation !== null,
  );

  // The full breakdown, surfaced on hover so the headline cell stays compact.
  const tip = $derived(
    `${$t('input {input} · output {output} · cached {cached} · non-cached {nonCached}', {
      input: formatTokens(usage.input),
      output: formatTokens(usage.output),
      cached: formatTokens(usage.cached),
      nonCached: formatTokens(usage.nonCached),
    })}${usage.measurement === 'estimated_partial' ? ` · ${$t('Estimated from a partial stream.')}` : ''}`,
  );
</script>

{#if measured && compact}
  <div
    data-testid="tokens-cell"
    class="whitespace-nowrap font-mono text-xs leading-tight tabular-nums"
    use:tooltip={{
      text: `${$t('cached')} ${formatTokens(usage.cached)} · ${tip}`,
      placement: 'top',
    }}
  >
    <span data-testid="tokens-input">↑ {formatTokens(usage.input)}</span>
    <span class="ml-2" data-testid="tokens-output">↓ {formatTokens(usage.output)}</span>
    {#if usage.measurement === 'estimated_partial'}
      <span data-testid="usage-measurement" class="ml-1 text-amber-700"
        >≈<span class="sr-only"> {$t('estimated · partial stream')}</span></span
      >
    {/if}
  </div>
{:else if measured}
  <div data-testid="tokens-cell" class="font-mono text-xs leading-tight" title={tip}>
    <div class="text-ink-body">
      <span data-testid="tokens-input">↑ {formatTokens(usage.input)}</span>
      <span class="ml-2" data-testid="tokens-output">↓ {formatTokens(usage.output)}</span>
    </div>
    <div class="text-ink-muted" data-testid="tokens-cached">
      {$t('cached')}
      {formatTokens(usage.cached)}
    </div>
    {#if usage.measurement === 'estimated_partial'}
      <div data-testid="usage-measurement" class="max-w-[8rem] whitespace-normal text-amber-700">
        ≈ {$t('estimated · partial stream')}
      </div>
    {/if}
  </div>
{:else}
  <span data-testid="tokens-cell" class="text-ink-muted">—</span>
{/if}
