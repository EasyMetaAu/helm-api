<script lang="ts">
  // The key to a trend chart's series: a short line swatch (dashed for a dashed series) and
  // the name. It sits on the section heading line, so the chart itself has no legend row.
  let {
    items,
    label,
  }: {
    items: Array<{ label: string; color: string; dashed?: boolean }>;
    /** Accessible name of the list. */
    label?: string;
  } = $props();
</script>

<ul
  aria-label={label}
  class="flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-ink-muted"
>
  {#each items as item (item.label)}
    <li class="flex items-center gap-1.5">
      <span
        data-ui="legend-swatch"
        data-dashed={item.dashed ? 'true' : undefined}
        class="w-4 {item.dashed ? 'h-0 border-t-2 border-dashed' : 'h-0.5 rounded'}"
        style:background-color={item.dashed ? undefined : item.color}
        style:border-color={item.dashed ? item.color : undefined}
      ></span>{item.label}
    </li>
  {/each}
</ul>
