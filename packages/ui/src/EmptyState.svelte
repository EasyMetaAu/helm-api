<script lang="ts">
  import type { Snippet } from 'svelte';

  // Nothing here yet: one muted sentence, an optional second line, and the next action.
  // Never a dashed box (the old `.empty-state` recipe stays for unmigrated pages).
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
  <p>{title}</p>
  {#if description}<p class="text-caption">{description}</p>{/if}
  {#if action}<div class="mt-2 flex flex-wrap items-center gap-2">{@render action()}</div>{/if}
</div>
