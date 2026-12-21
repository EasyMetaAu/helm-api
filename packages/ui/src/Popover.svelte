<script lang="ts" module>
  export type TriggerProps = {
    onclick: () => void;
    'aria-expanded': boolean;
    'aria-haspopup': 'dialog';
    'aria-controls': string | undefined;
  };
  let seq = 0;
</script>

<script lang="ts">
  import type { Placement } from '@floating-ui/dom';
  import type { Snippet } from 'svelte';
  import { floating } from './floating.js';

  // A click-to-open panel anchored to a trigger (user menu, key menu). The panel is a
  // dialog in the top layer (see ./floating.ts), so no container can clip or cover it.
  // Keyboard: opening moves focus to the first control, Escape closes and puts focus
  // back on the trigger, and Tabbing out of the panel closes it. A press outside closes.
  //
  // The trigger is rendered by the caller (so it can be any button) and receives the
  // props it must spread: `onclick`, `aria-expanded`, `aria-haspopup`, `aria-controls`.
  let {
    open = $bindable(false),
    label,
    placement = 'bottom-end',
    class: panelClass = '',
    trigger,
    children,
  }: {
    open?: boolean;
    /** Accessible name of the panel. */
    label: string;
    placement?: Placement;
    class?: string;
    trigger: Snippet<[TriggerProps]>;
    children: Snippet;
  } = $props();

  const id = `helm-popover-${++seq}`;
  let anchor = $state<HTMLElement | null>(null);
  let panel = $state<HTMLElement | null>(null);

  const FOCUSABLE =
    'a[href], button:not([disabled]), input:not([disabled]), [role="switch"]:not([disabled]), [tabindex]:not([tabindex="-1"])';

  function close(restoreFocus: boolean): void {
    open = false;
    if (restoreFocus) anchor?.querySelector<HTMLElement>('button, a[href]')?.focus();
  }

  // Focus the first control once the panel is mounted (it is created on open).
  $effect(() => {
    if (!open || !panel) return;
    (panel.querySelector<HTMLElement>(FOCUSABLE) ?? panel).focus();
  });

  // The panel lives at the end of <body>, so Tab off its last control would leave the
  // page. Close and hand focus back to the trigger instead (Shift+Tab off the first too).
  function onPanelKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Tab' || !panel) return;
    const items = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if ((!event.shiftKey && (active === last || !last)) || (event.shiftKey && active === first)) {
      event.preventDefault();
      close(true);
    }
  }

  $effect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (anchor?.contains(target) || panel?.contains(target)) return;
      close(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close(true);
      }
    };
    // Focus moving elsewhere (a script, a pointer-less jump) closes the panel.
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target as Node;
      if (anchor?.contains(target) || panel?.contains(target)) return;
      close(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('focusin', onFocusIn);
    };
  });
</script>

<span class="inline-flex" bind:this={anchor}>
  {@render trigger({
    onclick: () => (open ? close(false) : (open = true)),
    'aria-expanded': open,
    'aria-haspopup': 'dialog',
    'aria-controls': open ? id : undefined,
  })}
</span>

{#if open && anchor}
  <div
    {id}
    bind:this={panel}
    popover="manual"
    role="dialog"
    aria-label={label}
    tabindex="-1"
    class="max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border border-border bg-surface p-1 text-body text-ink-body shadow-lg outline-none {panelClass}"
    use:floating={{ anchor, placement, gap: 6 }}
    onkeydown={onPanelKeydown}
  >
    {@render children()}
  </div>
{/if}
