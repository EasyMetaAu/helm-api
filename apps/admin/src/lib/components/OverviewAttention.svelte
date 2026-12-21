<script lang="ts">
  import { base } from '$app/paths';
  import { formatCount } from '$lib/format.js';
  import { t } from '$lib/i18n';
  import { attentionHref, type AttentionSummary } from '$lib/overview-attention.js';

  // The strip at the top of the Overview: what needs a look right now, each item a link to
  // the already-filtered list. Calm → one quiet line. Presentation only (see
  // overview-attention.ts); `summary` is null while the reads are in flight or all failed,
  // in which case nothing is drawn.
  let { summary }: { summary: AttentionSummary | null } = $props();

  function label(item: AttentionSummary['items'][number]): string {
    if (item.kind === 'accounts') {
      return $t('{count} accounts need attention', { count: formatCount(item.count) });
    }
    if (item.kind === 'errors') {
      return $t('{count} errors ({rate}%)', {
        count: formatCount(item.count),
        rate:
          (item.ratePct ?? 0) < 10 ? (item.ratePct ?? 0).toFixed(1) : Math.round(item.ratePct ?? 0),
      });
    }
    return $t('{count} keys over budget', { count: formatCount(item.count) });
  }

  const TONE: Record<'warning' | 'danger', string> = {
    warning: 'border-warning/30 bg-warning-soft text-warning-fg hover:border-warning/60',
    danger: 'border-danger/30 bg-danger-soft text-danger-fg hover:border-danger/60',
  };
</script>

{#if summary}
  {#if summary.calm}
    <p
      data-testid="attention-calm"
      class="flex flex-wrap items-center gap-x-2 text-sm text-ink-muted"
    >
      <span class="text-success" aria-hidden="true">✓</span>
      <span class="font-medium text-ink-strong">{$t('All good')}</span>
      {#if summary.healthyAccounts !== null}
        <span
          >· {$t('{count} accounts normal', { count: formatCount(summary.healthyAccounts) })}</span
        >
      {/if}
      {#if summary.errorRatePct !== null}
        <span
          >· {$t('Error rate {rate}%', {
            rate:
              summary.errorRatePct < 10
                ? summary.errorRatePct.toFixed(1)
                : Math.round(summary.errorRatePct),
          })}</span
        >
      {/if}
    </p>
  {:else}
    <ul
      data-testid="attention-strip"
      class="flex flex-wrap gap-2"
      aria-label={$t('Needs attention')}
    >
      {#each summary.items as item (item.kind)}
        <li>
          <a
            data-testid="attention-{item.kind}"
            class="inline-flex min-h-11 items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 fine:min-h-9 {TONE[
              item.tone
            ]}"
            href={attentionHref(base, item.href)}
          >
            <span
              class="size-2 shrink-0 rounded-full {item.tone === 'danger'
                ? 'bg-danger'
                : 'bg-warning'}"
            ></span>
            {label(item)}
            <span aria-hidden="true">→</span>
          </a>
        </li>
      {/each}
    </ul>
  {/if}
{/if}
