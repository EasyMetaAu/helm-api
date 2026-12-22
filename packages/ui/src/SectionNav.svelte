<script lang="ts">
  import { onMount } from 'svelte';
  import { pickActiveSection } from './section-nav.js';
  import { hrefWithParam } from './url-param.js';

  // A sticky horizontal row of anchors for a long page (Settings): no left rail, so the
  // content keeps the full width. The current section lives in the URL (`?section=`):
  //  - clicking a link scrolls to the section and PUSHES a history entry (back returns);
  //  - scrolling REPLACES the URL as another section takes over (no history spam);
  //  - opening a link that already has `?section=x` scrolls there on load.
  // Pass `active` (the value read from the URL) and, when the page owns navigation
  // (SvelteKit), `onpush` / `onreplace` instead of the raw History API.
  // Each section must carry `id` (the `Section` primitive's `id` prop).
  let {
    items,
    active,
    label,
    param = 'section',
    offset = 72,
    onpush,
    onreplace,
    testid,
  }: {
    items: Array<{ id: string; label: string; testid?: string }>;
    active?: string;
    /** Accessible name of the nav. */
    label: string;
    param?: string;
    /** Distance from the viewport top at which a section counts as current. */
    offset?: number;
    onpush?: (id: string) => void;
    onreplace?: (id: string) => void;
    testid?: string;
  } = $props();

  let current = $state('');
  let lockUntil = 0;

  $effect.pre(() => {
    current = active ?? items[0]?.id ?? '';
  });

  const hrefs = $derived.by(() => {
    void current;
    const loc = typeof window === 'undefined' ? null : window.location;
    return Object.fromEntries(
      items.map((item) => [
        item.id,
        hrefWithParam(loc?.pathname ?? '', loc?.search ?? '', param, item.id),
      ]),
    );
  });

  function urlFor(id: string): string {
    return hrefWithParam(window.location.pathname, window.location.search, param, id);
  }

  function reducedMotion(): boolean {
    return (
      typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  }

  function onclick(event: MouseEvent, id: string): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    current = id;
    // The smooth scroll fires many scroll events; ignore them so the spy does not fight it.
    lockUntil = Date.now() + 800;
    document
      .getElementById(id)
      ?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
    if (onpush) onpush(id);
    else history.pushState(history.state, '', urlFor(id));
  }

  let frame = 0;
  function spy(event: Event): void {
    if (Date.now() < lockUntil || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const rects = items.flatMap((item) => {
        const el = document.getElementById(item.id);
        if (!el) return [];
        const box = el.getBoundingClientRect();
        return [{ id: item.id, top: box.top, bottom: box.bottom }];
      });
      const scroller = event.target instanceof Element ? event.target : document.scrollingElement;
      const atEnd = scroller
        ? scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2 &&
          scroller.scrollHeight > scroller.clientHeight
        : false;
      const next = pickActiveSection(rects, offset, atEnd);
      if (next === null || next === current) return;
      current = next;
      if (onreplace) onreplace(next);
      else history.replaceState(history.state, '', urlFor(next));
    });
  }

  onMount(() => {
    // A link opened with ?section=x lands on x.
    // A short page cannot bring the last sections to the top, so the spy would otherwise
    // pick an earlier one right after the jump and overwrite the link that was opened.
    if (active) {
      lockUntil = Date.now() + 800;
      document.getElementById(active)?.scrollIntoView({ block: 'start' });
    }
    // `scroll` does not bubble from an element, so listen in the capture phase to catch the
    // page's own scroll area (the app shell scrolls <main>, not the window).
    document.addEventListener('scroll', spy, { capture: true, passive: true });
    return () => document.removeEventListener('scroll', spy, { capture: true });
  });
</script>

<nav
  aria-label={label}
  data-ui="section-nav"
  data-testid={testid}
  class="sticky top-0 z-10 flex gap-5 overflow-x-auto border-b border-border-hair bg-[color-mix(in_srgb,var(--nav-bg,var(--color-surface))_95%,transparent)] backdrop-blur"
>
  {#each items as item (item.id)}
    <a
      href={hrefs[item.id]}
      data-testid={item.testid}
      aria-current={item.id === current ? 'location' : undefined}
      class="-mb-px inline-flex min-h-11 shrink-0 items-center whitespace-nowrap border-b-2 border-transparent px-1 text-body font-medium text-ink-muted transition-colors hover:text-ink-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 aria-[current=location]:border-action aria-[current=location]:text-ink fine:min-h-9"
      onclick={(event) => onclick(event, item.id)}
    >
      {item.label}
    </a>
  {/each}
</nav>
