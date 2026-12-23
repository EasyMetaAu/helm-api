<script lang="ts">
  import type { Snippet } from 'svelte';

  // Nothing here yet: what is empty (a medium-weight sentence), one muted line on why or what
  // to do, then the next action. Left-aligned, no illustration, never a dashed box (the old
  // `.empty-state` recipe stays for unmigrated pages). In a card that owns its edges (a table)
  // the card's CSS gives it the card inset and 40px of air above and below.
  let {
    title,
    description,
    action,
    testid,
  }: {
    title: string;
    description?: string;
    /** The next step: a link or a button. */
    action?: Snippet;
    testid?: string;
  } = $props();
</script>

<div
  data-ui="empty-state"
  data-testid={testid}
  class="flex flex-col items-start gap-1 py-6 text-body text-ink-muted"
>
  <p class="font-medium text-ink-body">{title}</p>
  {#if description}<p class="text-body text-ink-muted">{description}</p>{/if}
  {#if action}<div class="mt-2 flex flex-wrap items-center gap-2">{@render action()}</div>{/if}
</div>
