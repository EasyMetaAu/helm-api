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
  };

  const MAX_STATS = 7;

  let {
    items,
    min = '9rem',
    testid,
  }: {
    items: Stat[];
    /** Smallest column width; the strip fits as many equal columns as this allows. */
    min?: string;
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

{#if shown.length > 0}
  <dl data-ui="stat-strip" data-testid={testid} class="stat-strip" style:--stat-min={min}>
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
