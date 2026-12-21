<script lang="ts">
  import { hrefWithParam } from './url-param.js';

  // Underline tab strip whose selection lives in the URL (`?tab=` by default).
  //
  // Every tab is a real link (`href` = current URL with the param set), so open-in-new-tab,
  // copy-link and the SvelteKit router work with no extra code. The page passes the
  // CURRENT value as `active` (read from the URL) and, when it wants to handle the change
  // itself (SvelteKit `goto` with replaceState, a dialog with no URL), an `onselect`: a plain
  // click then calls it instead of navigating. A modified click (cmd/ctrl/shift, middle
  // button) is always left to the browser. Arrow keys, Home and End move between tabs and
  // select them; the strip scrolls sideways when it does not fit.
  //
  // The caller renders the panel with `id="{idPrefix}-panel"` and
  // `aria-labelledby="{idPrefix}-tab-{active}"` when it wants the full tabs pattern.
  let {
    items,
    active,
    label,
    param = 'tab',
    onselect,
    idPrefix = 'tabs',
    testid,
  }: {
    items: Array<{ id: string; label: string; count?: number; testid?: string }>;
    active: string;
    /** Accessible name of the tab list. */
    label: string;
    param?: string;
    onselect?: (id: string) => void;
    idPrefix?: string;
    testid?: string;
  } = $props();

  // Re-derived whenever the active tab changes (the URL changed with it).
  const hrefs = $derived.by(() => {
    void active;
    const loc = typeof window === 'undefined' ? null : window.location;
    return Object.fromEntries(
      items.map((item) => [
        item.id,
        hrefWithParam(loc?.pathname ?? '', loc?.search ?? '', param, item.id),
      ]),
    );
  });

  function select(id: string): void {
    onselect?.(id);
  }

  function onclick(event: MouseEvent, id: string): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    if (!onselect) return;
    event.preventDefault();
    select(id);
  }

  function onkeydown(event: KeyboardEvent): void {
    const index = items.findIndex((item) => item.id === active);
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % items.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + items.length) % items.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else return;
    event.preventDefault();
    const target = items[next];
    if (!target) return;
    if (onselect) select(target.id);
    else (document.getElementById(`${idPrefix}-tab-${target.id}`) as HTMLElement | null)?.click();
    queueMicrotask(() =>
      document.getElementById(`${idPrefix}-tab-${target.id}`)?.focus({ preventScroll: true }),
    );
  }
</script>

<!-- svelte-ignore a11y_interactive_supports_focus -->
<div
  role="tablist"
  aria-label={label}
  data-ui="tabs"
  data-testid={testid}
  class="flex gap-5 overflow-x-auto border-b border-border-hair"
  {onkeydown}
>
  {#each items as item (item.id)}
    <a
      role="tab"
      id="{idPrefix}-tab-{item.id}"
      href={hrefs[item.id]}
      data-testid={item.testid ?? `tab-${item.id}`}
      aria-selected={item.id === active}
      aria-controls="{idPrefix}-panel"
      tabindex={item.id === active ? 0 : -1}
      class="tab-btn inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap fine:min-h-0"
      onclick={(event) => onclick(event, item.id)}
    >
      {item.label}
      {#if item.count !== undefined}
        <span class="text-caption font-normal tabular-nums text-ink-muted">{item.count}</span>
      {/if}
    </a>
  {/each}
</div>
