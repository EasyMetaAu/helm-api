<script lang="ts">
  import type { Snippet } from 'svelte';
  import Breadcrumbs from './Breadcrumbs.svelte';
  import type { Crumb } from './nav.js';

  // The 56px header of the shell: the breadcrumb trail on the left (detail pages only), the
  // app's own cluster on the right (`right`: health, account menu ...). A list page has no
  // trail; on a phone the logo mark stands there instead of a second copy of the page title.
  let {
    crumbs,
    homeHref,
    breadcrumbLabel,
    right,
  }: {
    crumbs: Crumb[];
    homeHref: string;
    breadcrumbLabel: string;
    right?: Snippet;
  } = $props();
</script>

<header
  class="flex h-14 shrink-0 items-center gap-3 border-b border-border bg-surface px-4 lg:px-6"
>
  {#if crumbs.length > 0}
    <Breadcrumbs {crumbs} label={breadcrumbLabel} />
  {:else}
    <a
      href={homeHref}
      data-testid="header-logo"
      class="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand text-white sm:hidden"
      aria-label="Helm"
    >
      <svg viewBox="0 0 64 64" class="h-5 w-5" fill="none" aria-hidden="true">
        <g fill="currentColor">
          <rect x="15" y="16" width="7" height="32" rx="3.5" />
          <rect x="42" y="16" width="7" height="32" rx="3.5" />
        </g>
        <g
          fill="none"
          stroke="currentColor"
          stroke-width="5"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M22 32H38" />
          <path d="M34 27l6 5-6 5" />
        </g>
      </svg>
    </a>
  {/if}
  {#if right}
    <div class="ml-auto flex shrink-0 items-center gap-2">
      {@render right()}
    </div>
  {/if}
</header>
