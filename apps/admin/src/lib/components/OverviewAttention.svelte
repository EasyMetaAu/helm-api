<script lang="ts">
  import { base } from '$app/paths';
  import { formatCount } from '$lib/format.js';
  import { t } from '$lib/i18n';
  import { attentionHref, type AttentionSummary } from '$lib/overview-attention.js';

  // The line at the top of the Overview: what needs a look right now, each item a text link
  // (status dot, one line) to the already-filtered list. Calm → one quiet sentence. Nothing
  // to report → nothing drawn. Presentation only (see overview-attention.ts); `summary` is
  // null while the reads are in flight or all failed, in which case nothing is drawn.
  let { summary }: { summary: AttentionSummary | null } = $props();

  function label(item: AttentionSummary['items'][number]): string {
    const count = formatCount(item.count);
    const one = item.count === 1;
    if (item.kind === 'accounts') {
      return one
        ? $t('{count} account needs attention', { count })
        : $t('{count} accounts need attention', { count });
    }
    if (item.kind === 'errors') {
      const rate =
        (item.ratePct ?? 0) < 10 ? (item.ratePct ?? 0).toFixed(1) : Math.round(item.ratePct ?? 0);
      return one
        ? $t('{count} error ({rate}%)', { count, rate })
        : $t('{count} errors ({rate}%)', { count, rate });
    }
    return one
      ? $t('{count} key over budget', { count })
      : $t('{count} keys over budget', { count });
  }

  // A link, not a chip: coloured text with a dot, no border and no fill.
  const TONE: Record<'warning' | 'danger', { link: string; dot: string }> = {
    warning: { link: 'text-warning-fg', dot: 'bg-warning' },
    danger: { link: 'text-danger-fg', dot: 'bg-danger' },
  };
</script>

{#if summary}
  {#if summary.calm}
    <p
      data-testid="attention-calm"
      class="flex flex-wrap items-center gap-x-2 text-body text-ink-muted"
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
  {:else if summary.items.length > 0}
    <ul
      data-testid="attention-strip"
      class="flex flex-wrap gap-x-6 gap-y-1"
      aria-label={$t('Needs attention')}
    >
      {#each summary.items as item (item.kind)}
        <li>
          <a
            data-testid="attention-{item.kind}"
            class="inline-flex min-h-11 items-center gap-2 rounded text-body font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 fine:min-h-8 {TONE[
              item.tone
            ].link}"
            href={attentionHref(base, item.href)}
          >
            <span
              data-ui="status-dot"
              class="size-2 shrink-0 rounded-full {TONE[item.tone].dot}"
              aria-hidden="true"
            ></span>
            {label(item)}
            <span aria-hidden="true">→</span>
          </a>
        </li>
      {/each}
    </ul>
  {/if}
{/if}
