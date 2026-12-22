<script lang="ts">
  import StatStrip from '../StatStrip.svelte';
  import type { ConclusionTone } from './conclusion.js';

  // The one hero of a request's detail page: the outcome in one plain sentence on a card (a
  // failure turns the border red and the card softly red, so the reason is the first thing
  // read), with the numbers that matter as one strip of divided cells beneath it. Nothing else
  // on the page repeats these numbers.
  let {
    tone,
    text,
    note,
    stats = [],
  }: {
    tone: ConclusionTone;
    text: string;
    /** A technical caveat shown under the sentence in muted text. */
    note?: string;
    stats?: Array<{
      key: string;
      label: string;
      value: string;
      hint?: string;
      testid?: string;
    }>;
  } = $props();

  const surface = $derived(
    tone === 'danger'
      ? 'border-danger/30 bg-danger-soft'
      : tone === 'warning'
        ? 'border-warning/40 bg-warning-soft'
        : 'border-border-frame bg-surface',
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
  data-ui="hero"
  data-tone={tone}
  class="ui-card overflow-hidden {surface}"
>
  <div class="flex items-start gap-2.5" style="padding: var(--space-card)">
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
  {#if stats.length > 0}
    <div class="border-t border-border-frame bg-surface">
      <StatStrip items={stats} variant="cells" />
    </div>
  {/if}
</div>
