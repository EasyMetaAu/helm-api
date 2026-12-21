<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { ConclusionTone } from './conclusion.js';

  // The strip under the page header of a request's detail page: the outcome in one plain
  // sentence, the numbers that matter beside it, and the page's actions on the right. It
  // is the first thing read, so a failure gets a soft red background and the reason in
  // words. From 1024px it stays pinned under the shell header while the page scrolls;
  // on a phone it scrolls away with the page (the screen is too small to spare the rows).
  let {
    tone,
    text,
    note,
    metrics = [],
    nav,
    actions,
  }: {
    tone: ConclusionTone;
    text: string;
    /** A technical caveat shown under the sentence in muted text. */
    note?: string;
    metrics?: Array<{ label: string; value: string; testid?: string }>;
    /** Previous / next request controls (left of the actions). */
    nav?: Snippet;
    /** Copy request ID, Retry / Replay. */
    actions?: Snippet;
  } = $props();

  const surface = $derived(
    tone === 'danger'
      ? 'border-red-200 bg-danger-soft'
      : tone === 'warning'
        ? 'border-amber-200 bg-warning-soft'
        : 'border-border bg-surface',
  );
  const dot = $derived(
    tone === 'danger'
      ? 'bg-danger'
      : tone === 'warning'
        ? 'bg-warning'
        : tone === 'success'
          ? 'bg-success'
          : 'bg-ink-faint',
  );
</script>

<div
  data-testid="conclusion-bar"
  data-tone={tone}
  class="z-10 flex flex-col gap-2 rounded-lg border px-4 py-3 lg:sticky lg:top-0 {surface}"
>
  <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
    <div class="flex min-w-0 flex-1 basis-72 items-start gap-2.5">
      <span class="mt-2 size-2 shrink-0 rounded-full {dot}" aria-hidden="true"></span>
      <div class="min-w-0">
        <p
          data-testid="conclusion-text"
          role="status"
          class="min-w-0 break-words text-heading font-semibold text-ink"
        >
          {text}
        </p>
        {#if note}
          <p data-testid="conclusion-note" class="mt-0.5 text-body text-ink-muted">{note}</p>
        {/if}
      </div>
    </div>
    {#if nav || actions}
      <div class="ml-auto flex flex-wrap items-center gap-2">
        {#if nav}{@render nav()}{/if}
        {#if actions}{@render actions()}{/if}
      </div>
    {/if}
  </div>
  {#if metrics.length > 0}
    <dl class="flex flex-wrap gap-x-6 gap-y-1 pl-[1.125rem] text-body">
      {#each metrics as metric (metric.label)}
        <div class="flex items-baseline gap-1.5">
          <dt class="text-caption text-ink-muted">{metric.label}</dt>
          <dd data-testid={metric.testid} class="tabular-nums text-ink-strong">{metric.value}</dd>
        </div>
      {/each}
    </dl>
  {/if}
</div>
