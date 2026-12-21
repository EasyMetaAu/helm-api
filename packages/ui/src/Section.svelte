<script lang="ts">
  import type { Snippet } from 'svelte';

  // A flat section: a heading (20px, or a 16px sub-heading at level 3), an optional count
  // and description, optional actions on the heading row, then the body. No border, no
  // fill; the page's section gap separates it from the next one. There is deliberately no
  // `class` prop: a section cannot be restyled into a box or a column.
  //
  // `id` is the anchor `SectionNav` scrolls to (`?section=`). `divider` draws a hairline
  // above the section (not on the first one).
  let {
    title,
    level = 2,
    count,
    description,
    divider = false,
    id,
    actions,
    testid,
    children,
  }: {
    title: string;
    level?: 2 | 3;
    count?: number;
    description?: string;
    divider?: boolean;
    id?: string;
    actions?: Snippet;
    testid?: string;
    children: Snippet;
  } = $props();

  const uid = $props.id();
  const headingId = $derived(`section-title-${uid}`);
</script>

<section
  {id}
  data-ui="section"
  data-testid={testid}
  data-divider={divider ? 'true' : undefined}
  aria-labelledby={headingId}
  class="ui-section flex min-w-0 scroll-mt-16 flex-col gap-4"
>
  <header class="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
    <div class="flex min-w-0 flex-col gap-1">
      <div class="flex flex-wrap items-baseline gap-x-2">
        <svelte:element
          this={`h${level}`}
          id={headingId}
          class={level === 2 ? 'section-title' : 'text-heading font-semibold text-ink'}
        >
          {title}
        </svelte:element>
        {#if count !== undefined}
          <span class="text-body tabular-nums text-ink-muted" data-testid="section-count">
            {count.toLocaleString('en-US')}
          </span>
        {/if}
      </div>
      {#if description}<p class="text-body text-ink-muted">{description}</p>{/if}
    </div>
    {#if actions}
      <div class="flex flex-wrap items-center gap-2">{@render actions()}</div>
    {/if}
  </header>
  {@render children()}
</section>
