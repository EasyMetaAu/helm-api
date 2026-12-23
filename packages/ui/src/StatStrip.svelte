<script lang="ts">
  import type { Snippet } from 'svelte';
  import { devWarn } from './dev.js';

  // The numbers that matter, as ONE flat band (hairline above and below, no tile
  // borders): label (12px, muted) above a 28px tabular value, then an optional hint.
  // At most 7 stats are drawn; merge the rest into a hint (more means nothing stands out).
  // Tone only marks an exception (`warn` / `danger`); a healthy number is plain ink.
  type Stat = {
    key: string;
    label: string;
    value: string;
    unit?: string;
    hint?: string | Snippet;
    /** `title` is the hover text (e.g. the baseline the change is measured against). */
    delta?: { text: string; trend: 'up' | 'down'; title?: string };
    /** Makes the value a link (e.g. errors → the filtered request list). */
    href?: string;
    tone?: 'warn' | 'danger';
    testid?: string;
    /** Hover explanation of the label (e.g. how a rate is measured). */
    title?: string;
    /** `cells` only: the value is words or a time, not a number. It uses a smaller size and may wrap. */
    text?: boolean;
  };

  const MAX_STATS = 7;

  let {
    items,
    min = '9rem',
    variant = 'band',
    density = 'default',
    placeholders = 0,
    testid,
  }: {
    items: Stat[];
    /** Smallest column width; the strip fits as many equal columns as this allows. */
    min?: string;
    /**
     * `band` (default) is the flat v2 strip. `cells` is the v3 KPI strip: put it in a
     * `Card` with `padding="none"`; every cell shows the big number, then its label, then a
     * muted sub-line, divided by 1px lines, and the cells follow the CARD's width.
     */
    variant?: 'band' | 'cells';
    /**
     * `compact` (band only) is the strip INSIDE a card that has no title: no hairlines (the
     * card is the frame), values at section size so a number and a time are one size.
     */
    density?: 'default' | 'compact';
    /**
     * While the numbers load (`items` empty), draw this many cells as grey bars in the strip's
     * own grid and text sizes (band only), so nothing moves when the real numbers arrive.
     */
    placeholders?: number;
    testid?: string;
  } = $props();

  const shown = $derived(items.slice(0, MAX_STATS));

  $effect.pre(() => {
    if (items.length > MAX_STATS) {
      devWarn(
        `@helm/ui StatStrip: ${items.length} stats given, only the first ${MAX_STATS} are shown.`,
      );
    }
  });
</script>

{#snippet extras(item: Stat)}
  {#if item.delta}
    <span class="stat-delta" data-trend={item.delta.trend} title={item.delta.title}
      >{item.delta.text}</span
    >
  {/if}
  {#if typeof item.hint === 'function'}
    <span class="text-caption text-ink-muted">{@render item.hint()}</span>
  {:else if item.hint}
    <span class="text-caption text-ink-muted">{item.hint}</span>
  {/if}
{/snippet}

{#if shown.length === 0 && placeholders > 0 && variant === 'band'}
  <!-- A transparent no-break space gives each bar its text line's height. -->
  <dl
    data-ui="stat-strip"
    data-density={density}
    data-count={placeholders}
    data-testid={testid}
    class="stat-strip"
    style:--stat-min={min}
    aria-hidden="true"
  >
    {#each Array.from({ length: placeholders }, (_, i) => i) as cell (cell)}
      <div class="flex min-w-0 flex-col gap-1">
        <dt class="text-caption">
          <span class="inline-block w-20 animate-pulse rounded bg-neutral-soft text-transparent"
            >&nbsp;</span
          >
        </dt>
        <dd class="m-0">
          <span class="stat-value">
            <span class="inline-block w-28 animate-pulse rounded bg-neutral-soft text-transparent"
              >&nbsp;</span
            >
          </span>
        </dd>
      </div>
    {/each}
  </dl>
{:else if shown.length > 0 && variant === 'cells'}
  <dl
    data-ui="stat-strip"
    data-variant="cells"
    data-count={shown.length}
    data-testid={testid}
    class="stat-cells"
  >
    {#each shown as item (item.key)}
      <div data-testid={item.testid} data-tone={item.tone} class="stat-cell">
        <dt class="stat-cell-label order-2" title={item.title}>{item.label}</dt>
        <dd class="order-1 m-0">
          {#if item.href}
            <a
              href={item.href}
              class={['stat-cell-value hover:underline', item.text && 'stat-cell-value-text']}
              >{item.value}{#if item.unit}<span class="stat-unit">{item.unit}</span>{/if}</a
            >
          {:else}
            <span class={['stat-cell-value', item.text && 'stat-cell-value-text']}
              >{item.value}{#if item.unit}<span class="stat-unit">{item.unit}</span>{/if}</span
            >
          {/if}
        </dd>
        {#if item.delta || item.hint}
          <dd class="order-3 m-0 flex min-w-0 flex-col gap-0.5">{@render extras(item)}</dd>
        {/if}
      </div>
    {/each}
  </dl>
{:else if shown.length > 0}
  <dl
    data-ui="stat-strip"
    data-density={density}
    data-count={shown.length}
    data-testid={testid}
    class="stat-strip"
    style:--stat-min={min}
  >
    {#each shown as item (item.key)}
      <div data-testid={item.testid} data-tone={item.tone} class="flex min-w-0 flex-col gap-1">
        <dt class="text-caption text-ink-muted" title={item.title}>{item.label}</dt>
        <dd class="m-0 flex min-w-0 flex-col gap-1">
          {#if item.href}
            <a href={item.href} class="stat-value hover:underline"
              >{item.value}{#if item.unit}<span class="stat-unit">{item.unit}</span>{/if}</a
            >
          {:else}
            <span class="stat-value"
              >{item.value}{#if item.unit}<span class="stat-unit">{item.unit}</span>{/if}</span
            >
          {/if}
          {#if item.delta}
            <span class="stat-delta" data-trend={item.delta.trend} title={item.delta.title}
              >{item.delta.text}</span
            >
          {/if}
          {#if typeof item.hint === 'function'}
            <span class="text-caption text-ink-muted">{@render item.hint()}</span>
          {:else if item.hint}
            <span class="text-caption text-ink-muted">{item.hint}</span>
          {/if}
        </dd>
      </div>
    {/each}
  </dl>
{/if}
