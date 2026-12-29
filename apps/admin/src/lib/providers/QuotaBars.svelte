<script lang="ts">
  // The bars and balance line of a quota cell: at most two compact bars (name, what is used, the
  // bar, the reset time under it), a "+N" for the rest with every window one hover away, and the
  // balance facts (credits, resets, limits) as one muted line. Used by the main account list and
  // by the upstream-usage card. The page owns the labels and the reset wording (they depend on
  // the provider and the language) and the cell around this; the component only draws them.
  import { t } from '$lib/i18n';
  import { tooltip } from '$lib/tooltip';
  import {
    QUOTA_BAR_CLASS,
    barWidth,
    quotaTone,
    shownWindows,
    wholePercent,
    type QuotaWindowRow,
  } from './quota-bar';

  let {
    windows,
    balances = [],
    showRemaining = false,
  }: {
    windows: QuotaWindowRow[];
    showRemaining?: boolean;
    balances?: Array<{ label: string; value: string; testid?: string }>;
  } = $props();

  const bars = $derived(shownWindows(windows));
</script>

{#if windows.length > 0}
  <div data-testid="provider-quota-windows" class="flex flex-wrap items-start gap-x-6 gap-y-2">
    {#each bars.shown as w (w.key)}
      {@const tone = quotaTone(w.used)}
      {@const used = showRemaining ? Number(w.used.toFixed(2)) : wholePercent(w.used)}
      <div class="min-w-0 {showRemaining ? 'w-60' : 'w-44'}">
        <div class="flex items-baseline justify-between gap-2 text-caption">
          <span class="truncate text-ink-muted" title={w.label}>{w.label}</span>
          <span class="shrink-0 font-medium tabular-nums text-ink-body"
            >{$t('{n}% used', { n: used })}</span
          >
        </div>
        <div
          class="progress-track mt-0.5"
          role="progressbar"
          aria-label={w.label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={used}
          aria-valuetext={$t('{n}% used', { n: used })}
        >
          <div
            class="progress-bar {QUOTA_BAR_CLASS[tone]}"
            data-tone={tone}
            style="width:{barWidth(w.used)}%"
          ></div>
        </div>
        {#if showRemaining || w.resetText}
          <div class="flex flex-wrap justify-between gap-x-2 text-caption text-ink-muted">
            {#if showRemaining}
              <span class="tabular-nums"
                >{$t('Remaining')} {Number((100 - w.used).toFixed(2))}%</span
              >
            {/if}
            {#if w.resetText}<span>{w.resetText}</span>{/if}
          </div>
        {/if}
      </div>
    {/each}
    {#if bars.hidden.length > 0}
      <span
        class="self-center text-caption text-ink-muted"
        data-testid="provider-quota-more"
        use:tooltip={bars.hidden
          .map((w) => `${w.label}: ${$t('{n}% used', { n: wholePercent(w.used) })}`)
          .join('\n')}>+{bars.hidden.length}</span
      >
    {/if}
  </div>
{/if}
{#if balances.length > 0}
  <p class="flex flex-wrap gap-x-4 gap-y-0.5 text-caption text-ink-muted">
    {#each balances as b (b.label)}
      <span
        >{b.label}
        <span class="tabular-nums text-ink-body" data-testid={b.testid}>{b.value}</span></span
      >
    {/each}
  </p>
{/if}
