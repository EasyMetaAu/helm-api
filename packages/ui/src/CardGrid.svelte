<script lang="ts">
  import type { Snippet } from 'svelte';

  // The 12-column grid the v3 cards sit on, and the only place cards may share a row. Each
  // `Card` inside states its own span per PAGE width, so a page decides explicitly: 12, 8 + 4,
  // 6 + 6, 4 + 4 + 4. Wide screens put MORE cards side by side; nothing inside a card is
  // stretched to fill (a bar, a form or a list is bounded by its card).
  //
  // An optional section label sits above the cards: 12px uppercase, muted, tracked, with a
  // right-side note and actions ("ROUTING GROUPS  ·····  models agents pick as one   New").
  // A count of what the group holds goes in `meta` WITH its unit ("7 lanes"): it is drawn right
  // after the label in the same text run ("GENERAL TIERS · 7 lanes"), never as a bare number
  // on the far side of the note.
  let {
    label,
    meta,
    metaTestid,
    note,
    actions,
    testid,
    children,
  }: {
    label?: string;
    /** Muted text after the label and a middle dot; a count says what it counts ("7 lanes"). */
    meta?: string;
    metaTestid?: string;
    note?: string;
    actions?: Snippet;
    testid?: string;
    children: Snippet;
  } = $props();
</script>

<div data-ui="card-grid" data-testid={testid} class="ui-card-grid-wrap">
  {#if label}
    <div class="ui-card-label">
      <div class="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <h2 class="ui-card-label-title">{label}</h2>
        {#if meta}
          <span class="ui-card-label-meta" aria-hidden="true">·</span>
          <span class="ui-card-label-meta" data-testid={metaTestid}>{meta}</span>
        {/if}
      </div>
      {#if note || actions}
        <div class="ui-card-label-note">
          {#if note}<span>{note}</span>{/if}
          {#if actions}{@render actions()}{/if}
        </div>
      {/if}
    </div>
  {/if}
  <div class="ui-card-grid">{@render children()}</div>
</div>
