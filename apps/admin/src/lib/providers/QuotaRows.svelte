<script lang="ts">
  import { t } from '$lib/i18n';

  // The quota windows of one account as compact meters, bounded by their card: the window name
  // and what is LEFT on one line (the number people look for, so it is the big one), the bar
  // under it, and when it resets under that. The bar is ink until a window runs low (75% used:
  // warning, 90%: danger), so colour marks the exception. A wide card lays the windows out in
  // two columns. The page owns the labels and the reset wording (they depend on the provider
  // and the language); this component only draws them.
  type QuotaRow = { key: string; label: string; used: number; resetText: string };

  let { windows }: { windows: QuotaRow[] } = $props();

  function tone(used: number): 'ok' | 'warn' | 'danger' {
    if (used >= 90) return 'danger';
    if (used >= 75) return 'warn';
    return 'ok';
  }
  const BAR = { ok: 'bg-ink', warn: 'bg-warning', danger: 'bg-danger' };
  const clamp = (used: number): number => Math.min(100, Math.max(0, used));
</script>

<ul
  class="m-0 grid list-none gap-x-10 gap-y-5 p-0 @2xl:grid-cols-2"
  data-testid="account-quota-windows"
>
  {#each windows as w (w.key)}
    {@const used = clamp(w.used)}
    <li class="flex min-w-0 flex-col gap-2" data-testid="account-quota-row">
      <div class="flex items-baseline justify-between gap-3">
        <span class="min-w-0 truncate text-body font-medium text-ink-strong">{w.label}</span>
        <span class="shrink-0 text-title font-semibold tabular-nums text-ink"
          >{$t('{n}% left', { n: Math.round(100 - used) })}</span
        >
      </div>
      <div
        class="progress-track"
        role="progressbar"
        aria-label={w.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(used)}
      >
        <div
          class="progress-bar {BAR[tone(used)]}"
          data-tone={tone(used)}
          style:width="{used}%"
        ></div>
      </div>
      {#if w.resetText}
        <span class="text-caption text-ink-muted">{w.resetText}</span>
      {/if}
    </li>
  {/each}
</ul>
