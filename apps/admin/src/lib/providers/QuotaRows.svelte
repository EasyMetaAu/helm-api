<script lang="ts">
  import { t } from '$lib/i18n';
  import { QUOTA_BAR_CLASS, barWidth, quotaTone, wholePercent } from './quota-bar';

  // The quota windows of one account as compact meters, bounded by their card: the window name
  // and what is USED on one line (the number people look for, so it is the big one), the bar
  // under it (its fill is what is used too), and when it resets under that. The bar changes
  // colour when a window fills up (see ./quota-bar, shared with the account list), so colour
  // marks the exception. A wide card lays the windows out in two columns. The page owns the
  // labels and the reset wording (they depend on the provider and the language); this
  // component only draws them.
  type QuotaRow = { key: string; label: string; used: number; resetText: string };

  let { windows, showRemaining = false }: { windows: QuotaRow[]; showRemaining?: boolean } =
    $props();
</script>

<ul
  class="m-0 grid list-none gap-x-10 gap-y-5 p-0 @2xl:grid-cols-2"
  data-testid="account-quota-windows"
>
  {#each windows as w (w.key)}
    {@const tone = quotaTone(w.used)}
    {@const used = showRemaining ? Number(w.used.toFixed(2)) : wholePercent(w.used)}
    <li class="flex min-w-0 flex-col gap-2" data-testid="account-quota-row">
      <div class="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span
          class="min-w-0 text-body font-medium text-ink-strong {showRemaining
            ? 'break-words'
            : 'truncate'}">{w.label}</span
        >
        <span class="shrink-0 text-title font-semibold tabular-nums text-ink"
          >{$t('{n}% used', { n: used })}</span
        >
      </div>
      <div
        class="progress-track"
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
          style:width="{barWidth(w.used)}%"
        ></div>
      </div>
      {#if showRemaining || w.resetText}
        <div class="flex flex-wrap justify-between gap-x-3 text-caption text-ink-muted">
          {#if showRemaining}
            <span class="tabular-nums">{$t('Remaining')} {Number((100 - w.used).toFixed(2))}%</span>
          {/if}
          {#if w.resetText}<span>{w.resetText}</span>{/if}
        </div>
      {/if}
    </li>
  {/each}
</ul>
