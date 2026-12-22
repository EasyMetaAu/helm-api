<script lang="ts">
  import { tooltip } from '../tooltip.js';
  import type { RequestRowData, RequestRowsContext } from './rows.js';

  // Compact per-request token cell. Read-only: renders the recorded `usage`, never recomputes
  // counts. The wide table only has room for the two headline numbers (↑ input / ↓ output);
  // the cached share and the FULL split (incl. non-cached) ride an instant tooltip.
  // `compact` (the request rows): the headline numbers only; otherwise a cached sub-line too.
  let {
    usage,
    compact = false,
    ctx,
  }: {
    usage: RequestRowData['usage'];
    compact?: boolean;
    ctx: Pick<RequestRowsContext, 't' | 'formatTokens'>;
  } = $props();

  const fmt = (n: number | null): string => ctx.formatTokens(n);

  // "Measured at all?" — a legacy/un-stamped record has every leaf null, so the cell
  // collapses to a single '—' (distinct from a measured 0, which shows "0").
  const measured = $derived(
    usage.input !== null ||
      usage.output !== null ||
      usage.cached !== null ||
      usage.cacheCreation !== null,
  );

  // The full breakdown, surfaced on hover so the headline cell stays compact.
  const tip = $derived(
    `${ctx.t('input {input} · output {output} · cached {cached} · non-cached {nonCached}', {
      input: fmt(usage.input),
      output: fmt(usage.output),
      cached: fmt(usage.cached),
      nonCached: fmt(usage.nonCached),
    })}${usage.estimated ? ` · ${ctx.t('Estimated from a partial stream.')}` : ''}`,
  );
</script>

{#if measured && compact}
  <div
    data-testid="tokens-cell"
    class="leading-tight whitespace-nowrap tabular-nums"
    use:tooltip={{
      text: `${ctx.t('cached')} ${fmt(usage.cached)} · ${tip}`,
      placement: 'top',
    }}
  >
    <span data-testid="tokens-input">↑ {fmt(usage.input)}</span>
    <span class="ml-2" data-testid="tokens-output">↓ {fmt(usage.output)}</span>
    {#if usage.estimated}
      <span data-testid="usage-measurement" class="ml-1 text-amber-700"
        >≈<span class="sr-only"> {ctx.t('estimated · partial stream')}</span></span
      >
    {/if}
  </div>
{:else if measured}
  <div data-testid="tokens-cell" class="font-mono text-caption leading-tight" title={tip}>
    <div class="text-ink-body">
      <span data-testid="tokens-input">↑ {fmt(usage.input)}</span>
      <span class="ml-2" data-testid="tokens-output">↓ {fmt(usage.output)}</span>
    </div>
    <div class="text-ink-muted" data-testid="tokens-cached">
      {ctx.t('cached')}
      {fmt(usage.cached)}
    </div>
    {#if usage.estimated}
      <div data-testid="usage-measurement" class="max-w-[8rem] whitespace-normal text-amber-700">
        ≈ {ctx.t('estimated · partial stream')}
      </div>
    {/if}
  </div>
{:else}
  <span data-testid="tokens-cell" class="text-ink-muted">—</span>
{/if}
