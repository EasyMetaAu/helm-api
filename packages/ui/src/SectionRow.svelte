<script lang="ts">
  import type { Snippet } from 'svelte';

  // Two flat sections that sit in ONE row on a wide page, and stack like any other sections
  // below that. It is the only sanctioned way for sections to share a row: the page is a
  // stack, so the row is a deliberate, marked exception for two charts that read together
  // (trend + model share) and would otherwise leave a wide screen half empty.
  //
  // The switch follows the PAGE container (`.ui-page`), not the viewport; the widths are in
  // helm.css (`.ui-section-row`). The sections keep their own headings, no frame and no
  // fill; their top edges line up. There is no `class` prop and no column prop.
  let { testid, children }: { testid?: string; children: Snippet } = $props();
</script>

<div data-ui="section-row" data-testid={testid} class="ui-section-row">
  {@render children()}
</div>
