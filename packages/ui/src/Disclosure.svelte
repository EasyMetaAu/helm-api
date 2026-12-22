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
  //
  // Dense data views (a JSON tree node, one row of a stream, one transcript block) set
  // `density="inline"`: no divider rules, no 44px row and no body padding, so hundreds of
  // them can stack. They may also pass a `header` snippet for a rich header (a badge, a
  // coloured key) instead of the plain `label`.
  import type { Snippet } from 'svelte';

  let {
    label,
    header,
    kind,
    summary,
    open = $bindable(false),
    tone = 'neutral',
    density = 'row',
    testid,
    triggerTestid,
    keepMounted = false,
    children,
  }: {
    /** Plain header text. Optional when a `header` snippet is given. */
    label?: string;
    /** Rich header content; replaces the plain `label` inside the header button. */
    header?: Snippet;
    /** Why this is folded: raw data, a log, advanced settings, or a long list. */
    kind: 'raw' | 'log' | 'advanced' | 'long';
    /** A count or one-line summary shown on the right of the header. */
    summary?: string;
    open?: boolean;
    /** `danger` colours the header for an error body; everything else is neutral. */
    tone?: 'neutral' | 'danger';
    /** `row` (default) is a full-width divided row; `inline` is the dense, rule-free form. */
    density?: 'row' | 'inline';
    testid?: string;
    /** Test id of the header button (the element that carries `aria-expanded`). */
    triggerTestid?: string;
    /**
     * Keep the content in the DOM while folded (hidden), for a short trace whose parts must
     * stay findable (tests, find-in-page, print). Big raw bodies leave this off.
     */
    keepMounted?: boolean;
    children: Snippet;
  } = $props();

  const uid = $props.id();
  const panelId = $derived(`disclosure-${uid}`);
  const buttonId = $derived(`disclosure-btn-${uid}`);
  const inline = $derived(density === 'inline');
</script>

<div
  data-ui="disclosure"
  data-kind={kind}
  data-density={density}
  data-testid={testid}
  data-open={open}
  class={inline ? '' : 'border-y border-border-hair'}
>
  <button
    type="button"
    id={buttonId}
    data-testid={triggerTestid}
    class="flex w-full cursor-pointer items-center text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 {inline
      ? 'gap-1 py-0.5 text-caption'
      : 'min-h-11 gap-2 px-1 py-2 text-body fine:min-h-0'} {tone === 'danger'
      ? 'text-danger-fg'
      : inline
        ? 'text-ink-body'
        : 'text-ink-strong hover:bg-canvas'}"
    aria-expanded={open}
    aria-controls={open || keepMounted ? panelId : undefined}
    onclick={() => (open = !open)}
  >
    <svg
      class="shrink-0 text-ink-faint transition-transform {inline ? 'size-3.5' : 'size-4'} {open
        ? 'rotate-90'
        : ''}"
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
    {#if header}
      <span class="min-w-0 flex-1 {inline ? '' : 'truncate font-medium'}">{@render header()}</span>
    {:else}
      <span class="min-w-0 flex-1 truncate font-medium">{label}</span>
    {/if}
    {#if summary}
      <span class="shrink-0 text-caption tabular-nums text-ink-muted">{summary}</span>
    {/if}
  </button>
  {#if open || keepMounted}
    <div
      id={panelId}
      role="region"
      aria-labelledby={buttonId}
      hidden={!open}
      class={inline ? '' : 'px-1 pt-1 pb-3'}
    >
      {@render children()}
    </div>
  {/if}
</div>
