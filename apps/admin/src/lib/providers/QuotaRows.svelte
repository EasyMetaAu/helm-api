<script lang="ts">
  import { t } from '$lib/i18n';

  // The quota windows of one account as flat 40px rows: label | bar | what is left | when it
  // resets. The bar is plain until a window runs low (75% used: warning, 90%: danger), so
  // colour marks the exception. On a narrow page a row wraps into three short lines.
  // The page owns the labels and the reset wording (they depend on the provider and the
  // language); this component only draws them.
  type QuotaRow = { key: string; label: string; used: number; resetText: string };

  let { windows }: { windows: QuotaRow[] } = $props();

  function tone(used: number): 'ok' | 'warn' | 'danger' {
    if (used >= 90) return 'danger';
    if (used >= 75) return 'warn';
    return 'ok';
  }
  const BAR = { ok: 'bg-ink-faint', warn: 'bg-warning', danger: 'bg-danger' };
  const clamp = (used: number): number => Math.min(100, Math.max(0, used));
</script>

<ul class="m-0 flex list-none flex-col p-0" data-testid="account-quota-windows">
  {#each windows as w (w.key)}
    {@const used = clamp(w.used)}
    <li
      class="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border-hair py-2 first:border-t-0 @min-[40rem]:min-h-10 @min-[40rem]:flex-nowrap"
      data-testid="account-quota-row"
    >
      <span
        class="min-w-0 flex-1 truncate text-body text-ink-muted @min-[40rem]:w-32 @min-[40rem]:flex-none"
        >{w.label}</span
      >
      <div
        class="progress-track order-3 w-full @min-[40rem]:order-none @min-[40rem]:flex-1"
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
      <span
        class="shrink-0 text-right text-body font-medium tabular-nums text-ink @min-[40rem]:w-20"
        >{$t('{n}% left', { n: Math.round(100 - used) })}</span
      >
      {#if w.resetText}
        <span
          class="order-4 w-full text-caption text-ink-muted @min-[40rem]:order-none @min-[40rem]:w-44 @min-[40rem]:text-right"
          >{w.resetText}</span
        >
      {:else}
        <span class="hidden @min-[40rem]:block @min-[40rem]:w-44" aria-hidden="true"></span>
      {/if}
    </li>
  {/each}
</ul>
