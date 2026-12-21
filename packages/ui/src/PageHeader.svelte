<script lang="ts">
  import type { Snippet } from 'svelte';

  // The one title block every admin and portal page opens with: title (display 28/36),
  // a one-line description, an optional meta line, and the page's actions on the right.
  // At most ONE primary action (`primary`); everything else goes in `secondary`. The
  // title block is the same on every page so the app reads as one product.
  let {
    title,
    description,
    titleExtra,
    meta,
    secondary,
    primary,
    class: className = '',
  }: {
    title: string;
    description?: string;
    /** Sits inline after the title (e.g. a help toggle or a status badge). */
    titleExtra?: Snippet;
    /** Small muted line under the description (timestamps, hints). */
    meta?: Snippet;
    /** Lower-emphasis actions, shown left of the primary one. */
    secondary?: Snippet;
    /** The page's single main action. */
    primary?: Snippet;
    class?: string;
  } = $props();
</script>

<header
  class="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 pb-2 {className}"
  data-testid="page-header"
>
  <div class="flex min-w-0 flex-[1_1_20rem] flex-col gap-1">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
      <h1 class="page-title">{title}</h1>
      {#if titleExtra}{@render titleExtra()}{/if}
    </div>
    {#if description}<p class="section-desc">{description}</p>{/if}
    {#if meta}
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-ink-muted">
        {@render meta()}
      </div>
    {/if}
  </div>
  {#if secondary || primary}
    <div
      class="flex max-w-full shrink-0 flex-wrap items-center gap-2"
      data-testid="page-header-actions"
    >
      {#if secondary}{@render secondary()}{/if}
      {#if primary}{@render primary()}{/if}
    </div>
  {/if}
</header>
