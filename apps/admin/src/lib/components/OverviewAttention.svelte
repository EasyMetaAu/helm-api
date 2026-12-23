<script lang="ts">
  import { AttentionLine } from '@helm/ui';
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

  const lineItems = $derived(
    (summary?.items ?? []).map((item) => ({
      kind: item.kind,
      tone: item.tone,
      label: label(item),
      href: attentionHref(base, item.href),
    })),
  );
</script>

{#if summary}
  {#if summary.calm}
    <p
      data-testid="attention-calm"
      class="flex flex-wrap items-center gap-x-2 text-body text-ink-muted"
    >
      <span class="text-success" aria-hidden="true">✓</span>
      <span class="font-medium text-ink-strong">{$t('All good')}</span>
      {#if summary.healthyAccounts !== null && summary.healthyAccounts > 0}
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
    <AttentionLine items={lineItems} label={$t('Needs attention')} />
  {/if}
{/if}
