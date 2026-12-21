<script lang="ts">
  // The one way to fold LONG or RAW content: raw JSON, stream events, a full payload, a
  // log, an advanced settings group, or a list longer than 12 items. Short, useful facts
  // (a decision reason, a status, a value under 80 characters, a list of 12 or fewer) are
  // never folded; show them. `kind` says which of the allowed reasons applies and is
  // required, so a review can grep why anything is hidden.
  //
  // The header is a full-width button row: chevron, label, and a count or one-line summary
  // on the right. It uses the shared touch target (44px on touch, compact with a mouse),
  // keeps a visible focus ring, and reports its state with `aria-expanded`. The content is
  // only mounted while open, so a big body costs nothing until it is wanted.
  //
  //   <Disclosure kind="raw" label="Raw events" summary="14 events" bind:open>…</Disclosure>
  import type { Snippet } from 'svelte';

  let {
    label,
    kind,
    summary,
    open = $bindable(false),
    tone = 'neutral',
    testid,
    triggerTestid,
    children,
  }: {
    label: string;
    /** Why this is folded: raw data, a log, advanced settings, or a long list. */
    kind: 'raw' | 'log' | 'advanced' | 'long';
    /** A count or one-line summary shown on the right of the header. */
    summary?: string;
    open?: boolean;
    /** `danger` colours the header for an error body; everything else is neutral. */
    tone?: 'neutral' | 'danger';
    testid?: string;
    /** Test id of the header button (the element that carries `aria-expanded`). */
    triggerTestid?: string;
    children: Snippet;
  } = $props();

  const uid = $props.id();
  const panelId = $derived(`disclosure-${uid}`);
  const buttonId = $derived(`disclosure-btn-${uid}`);
</script>

<div
  data-ui="disclosure"
  data-kind={kind}
  data-testid={testid}
  data-open={open}
  class="border-y border-border-hair"
>
  <button
    type="button"
    id={buttonId}
    data-testid={triggerTestid}
    class="flex min-h-11 w-full cursor-pointer items-center gap-2 px-1 py-2 text-left text-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 fine:min-h-0 {tone ===
    'danger'
      ? 'text-danger-fg'
      : 'text-ink-strong hover:bg-canvas'}"
    aria-expanded={open}
    aria-controls={open ? panelId : undefined}
    onclick={() => (open = !open)}
  >
    <svg
      class="size-4 shrink-0 text-ink-faint transition-transform {open ? 'rotate-90' : ''}"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="1.75"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="m7.5 5 5 5-5 5" />
    </svg>
    <span class="min-w-0 flex-1 truncate font-medium">{label}</span>
    {#if summary}
      <span class="shrink-0 text-caption tabular-nums text-ink-muted">{summary}</span>
    {/if}
  </button>
  {#if open}
    <div id={panelId} role="region" aria-labelledby={buttonId} class="px-1 pt-1 pb-3">
      {@render children()}
    </div>
  {/if}
</div>
