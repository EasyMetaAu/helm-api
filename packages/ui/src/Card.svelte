<script lang="ts">
  import { getContext, setContext, type Snippet } from 'svelte';
  import { devWarn } from './dev.js';

  // The v3 card: ONE meaningful object or topic on the canvas ("Quota", "This period",
  // "Routing", "Request"), never a two-line fragment. White, a soft 1px border, radius 14,
  // padding 20 (24 on a wide page) and no shadow.
  //
  //   header   title (15px/600) + an optional muted `meta` after a middle dot, and `actions`
  //            on the right (a segmented control, a link, a menu);
  //   body     the children;
  //   footer   an optional INSET strip under the body (a muted note, an update time).
  //
  // Inside a `CardGrid` a card states how many of the 12 columns it takes, per PAGE width:
  // `span={{ base: 12, lg: 8, xxl: 6 }}` (md 40rem, lg 64rem, xl 96rem, xxl 128rem; each
  // breakpoint inherits the one before it). A card is not nestable (a box in a box is the
  // tofu this system exists to prevent): nesting warns in development. There is no `class`
  // prop: a card cannot be restyled.
  type Span = { base?: number; md?: number; lg?: number; xl?: number; xxl?: number };

  let {
    title,
    meta,
    actions,
    footer,
    span,
    padding = 'md',
    fit = false,
    level = 2,
    id,
    region,
    testid,
    children,
  }: {
    /** Makes the card a named landmark (`<section aria-label>`): for a card that is a page's own area. */
    region?: string;
    /** The anchor a `SectionNav` scrolls to. */
    id?: string;
    title?: string;
    /** Muted text after the title and a middle dot ("routing group · 3 on"). */
    meta?: string;
    actions?: Snippet;
    /** Inset strip under the body. */
    footer?: Snippet;
    span?: Span;
    /** `none` leaves the padding to the content (a list that owns its edges). */
    padding?: 'md' | 'none';
    /** Size to the content instead of stretching to the row's tallest card. */
    fit?: boolean;
    level?: 2 | 3;
    testid?: string;
    children: Snippet;
  } = $props();

  const CARD = 'helm-ui-card';
  if (getContext(CARD)) devWarn('@helm/ui Card: cards cannot nest; make the inner one flat.');
  setContext(CARD, true);

  // Without a span a card takes the whole row, so a card outside a CardGrid still fills it.
</script>

<svelte:element
  this={region ? 'section' : 'div'}
  {id}
  aria-label={region}
  data-ui="card"
  data-testid={testid}
  data-padding={padding === 'none' ? 'none' : undefined}
  data-fit={fit ? 'true' : undefined}
  class="ui-card"
  style:--span={span?.base ?? 12}
  style:--span-md={span?.md}
  style:--span-lg={span?.lg}
  style:--span-xl={span?.xl}
  style:--span-xxl={span?.xxl}
>
  {#if title || actions}
    <header class="ui-card-head">
      <div class="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        {#if title}
          <svelte:element this={`h${level}`} class="ui-card-title">{title}</svelte:element>
          {#if meta}
            <span class="ui-card-meta ui-card-dot" aria-hidden="true">·</span>
            <span class="ui-card-meta">{meta}</span>
          {/if}
        {/if}
      </div>
      {#if actions}
        <div class="ui-card-actions flex flex-wrap items-center gap-2">{@render actions()}</div>
      {/if}
    </header>
  {/if}
  <div class="ui-card-body">{@render children()}</div>
  {#if footer}
    <footer class="ui-card-foot">{@render footer()}</footer>
  {/if}
</svelte:element>
