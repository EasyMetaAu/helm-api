<script lang="ts" generics="T">
  // A short list the user can put in order: drag the grip with a mouse or finger, or focus
  // the grip and press the arrow keys (Home/End jump to the ends). Every way of moving goes
  // through `moveItem`, so the resulting order is the same. The new position is announced in
  // a polite live region, and focus stays with the item that moved.
  //
  // The list is controlled: it reports the new order through `onreorder` and the caller
  // updates its own array. The caller draws each row and places the grip with `handle`:
  //   {#snippet row(item, index, handle)} {@render handle()} … {/snippet}
  import { type Snippet, tick } from 'svelte';
  import { dropIndex, keyboardTarget, moveItem } from './reorder.js';

  let {
    items,
    onreorder,
    row,
    label,
    handleLabel,
    movedLabel,
    disabled = false,
    rowTestid,
    rowClass = '',
  }: {
    items: T[];
    onreorder: (next: T[], from: number, to: number) => void;
    row: Snippet<[item: T, index: number, handle: Snippet]>;
    /** Accessible name of the list. */
    label: string;
    /** Accessible name of the grip of row `index` (0-based). */
    handleLabel: (index: number) => string;
    /** Live-region text after a move; `position` is 1-based. */
    movedLabel: (position: number, total: number) => string;
    disabled?: boolean;
    rowTestid?: string;
    rowClass?: string;
  } = $props();

  let list = $state<HTMLUListElement>();
  let dragging = $state<number | null>(null);
  let announcement = $state('');
  let stopDrag: (() => void) | null = null;

  const locked = $derived(disabled || items.length < 2);

  function move(from: number, to: number): void {
    const next = moveItem(items, from, to);
    onreorder(next, from, to);
    announcement = movedLabel(to + 1, items.length);
  }

  async function focusHandle(index: number): Promise<void> {
    await tick();
    list?.querySelectorAll<HTMLElement>('[data-reorder-handle]')[index]?.focus();
  }

  function onkeydown(index: number, event: KeyboardEvent): void {
    const target = keyboardTarget(event.key, index, items.length);
    if (target === null) return;
    event.preventDefault();
    move(index, target);
    void focusHandle(target);
  }

  function endDrag(): void {
    stopDrag?.();
    stopDrag = null;
    dragging = null;
  }

  function onpointerdown(index: number, event: PointerEvent): void {
    if (event.button !== 0 || locked) return;
    endDrag();
    event.preventDefault();
    dragging = index;
    const pointerId = event.pointerId;
    const onMove = (next: PointerEvent) => {
      if (next.pointerId !== pointerId || dragging === null || !list) return;
      next.preventDefault();
      const rows = Array.from(list.children, (el) => el.getBoundingClientRect());
      const to = dropIndex(rows, next.clientY);
      if (to >= 0 && to !== dragging) {
        move(dragging, to);
        dragging = to;
      }
    };
    const onUp = (next: PointerEvent) => {
      if (next.pointerId === pointerId) endDrag();
    };
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    stopDrag = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }

  $effect(() => endDrag);
</script>

<ul bind:this={list} class="flex min-w-0 flex-col gap-3" aria-label={label}>
  {#each items as item, index}
    {#snippet handle()}
      <button
        type="button"
        class="btn-icon shrink-0 cursor-grab touch-none text-ink-faint hover:text-ink-strong active:cursor-grabbing"
        aria-label={handleLabel(index)}
        data-reorder-handle
        data-testid="reorder-handle"
        disabled={locked}
        onpointerdown={(event) => onpointerdown(index, event)}
        onkeydown={(event) => onkeydown(index, event)}
      >
        <svg viewBox="0 0 20 20" class="h-4 w-4" fill="currentColor" aria-hidden="true">
          <path
            d="M7 5.25a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Zm0 4.75a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Zm-1.25 6a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5Zm9.75-10.75a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0ZM14.25 11.25a1.25 1.25 0 1 0 0-2.5 1.25 1.25 0 0 0 0 2.5Zm1.25 3.5a1.25 1.25 0 1 1-2.5 0 1.25 1.25 0 0 1 2.5 0Z"
          />
        </svg>
      </button>
    {/snippet}
    <li
      class="{rowClass} {dragging === index ? 'opacity-60 ring-2 ring-slate-300' : ''}"
      data-testid={rowTestid}
    >
      {@render row(item, index, handle)}
    </li>
  {/each}
</ul>
<div class="sr-only" aria-live="polite" data-testid="reorder-live">{announcement}</div>
