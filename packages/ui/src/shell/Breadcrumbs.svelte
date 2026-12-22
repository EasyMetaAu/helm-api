<script lang="ts">
  import type { Crumb } from './nav.js';

  // Where am I: `Requests › Request details`. Only detail pages have a trail; the parent
  // crumb is the way back (same destination, including the ?from= filter state).
  let { crumbs, label }: { crumbs: Crumb[]; label: string } = $props();
</script>

{#if crumbs.length > 0}
  <nav aria-label={label} class="min-w-0">
    <ol class="flex min-w-0 items-center gap-1.5 text-body">
      {#each crumbs as crumb, index (index)}
        {@const last = index === crumbs.length - 1}
        <li class="flex min-w-0 items-center gap-1.5">
          {#if index > 0}
            <svg
              class="h-4 w-4 shrink-0 text-ink-faint"
              fill="none"
              viewBox="0 0 24 24"
              stroke-width="1.8"
              stroke="currentColor"
              aria-hidden="true"
              ><path stroke-linecap="round" stroke-linejoin="round" d="m9 5 7 7-7 7" /></svg
            >
          {/if}
          {#if last || !crumb.href}
            <span
              class="truncate font-medium text-ink"
              aria-current={last ? 'page' : undefined}
              title={crumb.label}>{crumb.label}</span
            >
          {:else}
            <a
              href={crumb.href}
              data-testid={crumb.testid}
              class="shrink-0 text-ink-muted transition-colors hover:text-ink">{crumb.label}</a
            >
          {/if}
        </li>
      {/each}
    </ol>
  </nav>
{/if}
