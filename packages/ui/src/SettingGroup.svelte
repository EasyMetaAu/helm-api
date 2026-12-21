<script lang="ts">
  import type { Snippet } from 'svelte';

  // A named run of settings: a 16px label (h3), then hairline rows (`SettingRow`). No box:
  // the label and the rows are enough. Every row of a group puts its control on ONE axis,
  // an 18rem column that starts at the same x in every group (see `.setting-group` in
  // helm.css), so selects, numbers and switches line up down the whole page.
  //
  // Leave `title` off when the section heading already names the only group.
  let {
    title,
    description,
    testid,
    children,
  }: {
    title?: string;
    description?: string;
    testid?: string;
    children: Snippet;
  } = $props();

  const uid = $props.id();
  const headingId = $derived(`setting-group-${uid}`);
</script>

<div
  class="setting-group"
  data-ui="setting-group"
  data-testid={testid}
  role="group"
  aria-labelledby={title ? headingId : undefined}
>
  {#if title}
    <h3 id={headingId} class="text-heading font-semibold text-ink">{title}</h3>
  {/if}
  {#if description}<p class="text-body text-ink-muted">{description}</p>{/if}
  <div data-ui="setting-rows" class="setting-rows">
    {@render children()}
  </div>
</div>
