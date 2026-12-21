<script lang="ts">
  import type { Snippet } from 'svelte';

  // A boxed message that needs the reader's attention: a warning about the data on the
  // page, a failed load, a hint. One of the few things allowed a surface. A healthy state
  // is NOT a callout (use a dot or plain text). `warn` and `danger` are announced as
  // alerts, `info` and `success` as polite status text.
  let {
    tone = 'info',
    title,
    icon,
    actions,
    testid,
    children,
  }: {
    tone?: 'info' | 'warn' | 'danger' | 'success';
    /** Optional bold first line. */
    title?: string;
    icon?: Snippet;
    /** Buttons or links on the right (below the text on a narrow page). */
    actions?: Snippet;
    testid?: string;
    children: Snippet;
  } = $props();

  const TONES = {
    info: 'border-info/25 bg-info-soft text-info-fg',
    success: 'border-success/25 bg-success-soft text-success-fg',
    warn: 'border-warning/30 bg-warning-soft text-warning-fg',
    danger: 'border-danger/25 bg-danger-soft text-danger-fg',
  } as const;
</script>

<div
  role={tone === 'warn' || tone === 'danger' ? 'alert' : 'status'}
  data-ui="callout"
  data-tone={tone}
  data-testid={testid}
  class="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-container border px-4 py-3 text-body {TONES[
    tone
  ]}"
>
  {#if icon}<span class="mt-0.5 shrink-0">{@render icon()}</span>{/if}
  <div class="flex min-w-0 flex-1 flex-col gap-0.5">
    {#if title}<p class="font-semibold">{title}</p>{/if}
    <div>{@render children()}</div>
  </div>
  {#if actions}<div class="flex shrink-0 flex-wrap items-center gap-2">
      {@render actions()}
    </div>{/if}
</div>
