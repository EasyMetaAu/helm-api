<script lang="ts">
  import type { Snippet } from 'svelte';
  import { registerCanvasPage } from './canvas.js';
  import Callout from './Callout.svelte';
  import PageHeader from './PageHeader.svelte';
  import Tabs from './Tabs.svelte';

  // The one page root. It owns the page padding, the gap between sections, and the size
  // container the spacing tokens read from (`--space-page` 16/32/40, `--space-section`
  // 32/40, `--space-panel` 16/24 by the PAGE width, not the viewport: the sidebar takes
  // 224px of a laptop). There is no width cap, no `class` prop and no column prop: sections
  // stack, and wide screens get more columns INSIDE a section.
  //
  // The head block is the shared PageHeader (title, description, meta, actions), an optional
  // back breadcrumb above it and an optional tab strip below. `state` swaps the body for a
  // busy skeleton or an error with a retry, keeping the title so the page does not jump.
  let {
    title,
    description,
    titleExtra,
    meta,
    primary,
    secondary,
    back,
    tabs,
    state = 'ready',
    error,
    loadingLabel = 'Loading',
    retryLabel = 'Retry',
    canvas = false,
    testid,
    children,
  }: {
    title: string;
    description?: string;
    titleExtra?: Snippet;
    meta?: Snippet;
    /** The page's single main action. */
    primary?: Snippet;
    /** At most two lower-emphasis actions; everything else belongs in a `⋯` menu. */
    secondary?: Snippet;
    back?: { href: string; label: string; testid?: string };
    tabs?: {
      items: Array<{ id: string; label: string; count?: number; testid?: string }>;
      active: string;
      label: string;
      param?: string;
      onselect?: (id: string) => void;
    };
    state?: 'ready' | 'loading' | 'error';
    error?: { message: string; onretry?: () => void };
    loadingLabel?: string;
    retryLabel?: string;
    /** v3: the page sits on the light grey canvas and is built from `Card`s in a `CardGrid`. */
    canvas?: boolean;
    testid?: string;
    children: Snippet;
  } = $props();

  // A canvas page tells the shell to paint its `<main>` grey while it is mounted.
  $effect(() => {
    if (canvas) return registerCanvasPage();
  });
</script>

<div
  class="ui-page"
  data-ui="page"
  data-canvas={canvas ? 'true' : undefined}
  data-testid={testid}
  aria-busy={state === 'loading' ? 'true' : undefined}
>
  <div class="ui-page-body">
    <div class="flex flex-col gap-3">
      {#if back}
        <nav aria-label={back.label} data-testid="page-back" class="text-body">
          <a
            href={back.href}
            data-testid={back.testid}
            class="link-inline inline-flex min-h-11 items-center gap-1 fine:min-h-0"
          >
            <span aria-hidden="true">‹</span>
            {back.label}
          </a>
        </nav>
      {/if}
      <PageHeader {title} {description} {titleExtra} {meta} {primary} {secondary} />
      {#if tabs}
        <Tabs
          items={tabs.items}
          active={tabs.active}
          label={tabs.label}
          param={tabs.param}
          onselect={tabs.onselect}
        />
      {/if}
    </div>

    {#if state === 'loading'}
      <div role="status" aria-label={loadingLabel} class="flex animate-pulse flex-col gap-4">
        <div class="h-6 w-48 rounded bg-canvas"></div>
        <div class="h-24 w-full rounded bg-canvas"></div>
        <div class="h-6 w-40 rounded bg-canvas"></div>
        <div class="h-40 w-full rounded bg-canvas"></div>
      </div>
    {:else if state === 'error'}
      {#snippet retry()}
        {#if error?.onretry}
          <button type="button" class="btn-secondary" onclick={error.onretry}>{retryLabel}</button>
        {/if}
      {/snippet}
      <Callout tone="danger" actions={error?.onretry ? retry : undefined}>
        {error?.message ?? ''}
      </Callout>
    {:else}
      {@render children()}
    {/if}
  </div>
</div>
