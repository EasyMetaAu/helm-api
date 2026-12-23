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

  let { windows }: { windows: QuotaRow[] } = $props();
</script>

<ul
  class="m-0 grid list-none gap-x-10 gap-y-5 p-0 @2xl:grid-cols-2"
  data-testid="account-quota-windows"
>
  {#each windows as w (w.key)}
    {@const tone = quotaTone(w.used)}
    <li class="flex min-w-0 flex-col gap-2" data-testid="account-quota-row">
      <div class="flex items-baseline justify-between gap-3">
        <span class="min-w-0 truncate text-body font-medium text-ink-strong">{w.label}</span>
        <span class="shrink-0 text-title font-semibold tabular-nums text-ink"
          >{$t('{n}% used', { n: wholePercent(w.used) })}</span
        >
      </div>
      <div
        class="progress-track"
        role="progressbar"
        aria-label={w.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={wholePercent(w.used)}
        aria-valuetext={$t('{n}% used', { n: wholePercent(w.used) })}
      >
        <div
          class="progress-bar {QUOTA_BAR_CLASS[tone]}"
          data-tone={tone}
          style:width="{barWidth(w.used)}%"
        ></div>
      </div>
      {#if w.resetText}
        <span class="text-caption text-ink-muted">{w.resetText}</span>
      {/if}
    </li>
  {/each}
</ul>
