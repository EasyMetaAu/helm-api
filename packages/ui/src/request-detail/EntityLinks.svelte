<script lang="ts">
  // "Where did this go?" row of a request's detail page: the key, upstream account, lane,
  // routing rule and session as chips that open the page that owns them. An entry without
  // a link (a deleted key, a request with no session rule) shows as plain text so the fact
  // is still readable. On a phone the row scrolls sideways instead of wrapping into a wall.
  export interface EntityLink {
    label: string;
    text: string;
    href?: string;
    title?: string;
    testid?: string;
  }

  let { items, label }: { items: EntityLink[]; label: string } = $props();
</script>

{#if items.length > 0}
  <nav
    aria-label={label}
    data-testid="entity-links"
    class="flex flex-nowrap items-center gap-2 overflow-x-auto sm:flex-wrap sm:overflow-visible"
  >
    {#each items as item (item.label)}
      {#if item.href}
        <a
          href={item.href}
          title={item.title}
          data-testid={item.testid}
          class="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded border border-border bg-surface px-2.5 py-1 text-body transition-colors hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 fine:min-h-0"
        >
          <span class="text-caption text-ink-muted">{item.label}</span>
          <span class="max-w-64 truncate font-medium text-ink-strong">{item.text}</span>
          <span class="text-ink-faint" aria-hidden="true">→</span>
        </a>
      {:else}
        <span
          title={item.title}
          data-testid={item.testid}
          class="inline-flex shrink-0 items-center gap-1.5 rounded border border-border-hair bg-canvas px-2.5 py-1 text-body"
        >
          <span class="text-caption text-ink-muted">{item.label}</span>
          <span class="max-w-64 truncate text-ink-body">{item.text}</span>
        </span>
      {/if}
    {/each}
  </nav>
{/if}
