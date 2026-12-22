<script lang="ts">
  // The line under a page title that says what needs a look right now: each item is a text
  // link (status dot, one line, arrow) to where it is fixed. Nothing to report draws nothing.
  // Labels and hrefs arrive final (translated, with the app's base path), so the same line
  // serves the admin and the portal. Test ids: `attention-strip` and `attention-<kind>`.
  let {
    items,
    label,
  }: {
    items: Array<{ kind: string; tone: 'warning' | 'danger'; label: string; href: string }>;
    /** The accessible name of the list. */
    label: string;
  } = $props();

  // A link, not a chip: coloured text with a dot, no border and no fill.
  const TONE: Record<'warning' | 'danger', { link: string; dot: string }> = {
    warning: { link: 'text-warning-fg', dot: 'bg-warning' },
    danger: { link: 'text-danger-fg', dot: 'bg-danger' },
  };
</script>

{#if items.length > 0}
  <ul data-testid="attention-strip" class="flex flex-wrap gap-x-6 gap-y-1" aria-label={label}>
    {#each items as item (item.kind)}
      <li>
        <a
          data-testid="attention-{item.kind}"
          class="inline-flex min-h-11 items-center gap-2 rounded text-body font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 fine:min-h-8 {TONE[
            item.tone
          ].link}"
          href={item.href}
        >
          <span
            data-ui="status-dot"
            class="size-2 shrink-0 rounded-full {TONE[item.tone].dot}"
            aria-hidden="true"
          ></span>
          {item.label}
          <span aria-hidden="true">→</span>
        </a>
      </li>
    {/each}
  </ul>
{/if}
