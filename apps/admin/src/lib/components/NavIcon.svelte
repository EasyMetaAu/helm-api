<script lang="ts">
  // One outline glyph from a single SVG path (see lib/shell.ts). Decorative: the link or
  // button around it carries the accessible name.
  let { d, class: className = 'h-5 w-5' }: { d: string; class?: string } = $props();
</script>

<svg
  class="shrink-0 {className}"
  fill="none"
  viewBox="0 0 24 24"
  stroke-width="1.6"
  stroke="currentColor"
  aria-hidden="true"
>
  <path stroke-linecap="round" stroke-linejoin="round" {d} />
</svg>
