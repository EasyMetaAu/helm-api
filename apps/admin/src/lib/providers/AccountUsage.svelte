<script lang="ts">
  // The usage cell of a table row: tokens and cost on the first line, then how many calls and
  // over which period. Used by the main account list and by the upstream-usage card.
  import { formatCount, formatTokens, formatUsd } from '$lib/format';
  import { t } from '$lib/i18n';

  let {
    tokens,
    requests,
    costUsd,
    rpm = null,
    period,
  }: {
    tokens: number;
    requests: number;
    costUsd: number | null | undefined;
    /** Calls per minute, when the source knows it. */
    rpm?: number | null;
    /** `today` for subscription accounts, `day` (the last 24 hours) for API keys. */
    period: 'today' | 'day';
  } = $props();

  const used = $derived(tokens > 0 || requests > 0 || (costUsd ?? 0) > 0);
</script>

<div data-testid="provider-used-cell" class="tabular-nums">
  {#if used}
    <div class="text-ink-body">
      {$t('{n} tokens', { n: formatTokens(tokens) })}
      <!-- An unknown cost is left out together with its dot, not printed as "—". -->
      {#if costUsd != null}<span class="text-ink-muted">· {formatUsd(costUsd)}</span>{/if}
    </div>
    <div
      class="text-caption text-ink-muted"
      data-testid="provider-calls-cell"
      title={rpm != null ? `${rpm} ${$t('per minute')}` : undefined}
    >
      {$t('{n} calls', {
        n: formatCount(requests),
      })}{#if rpm != null}{` · ${rpm}/${$t('min')}`}{/if}
      · {period === 'day' ? $t('Last 24 hours') : $t('Today')}
    </div>
  {:else}
    <span class="text-ink-muted" data-testid="provider-calls-cell" data-empty>—</span>
  {/if}
</div>
