<script lang="ts" module>
  // Open dialogs, oldest first. A dialog that stands on another one (a delete confirmation over
  // an edit form) is the only one that answers Escape.
  const openDialogs: symbol[] = [];
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';

  // Reusable centered modal: fixed full-screen backdrop, a scrim that dismisses on
  // click, Escape-to-close, and body scroll-lock while open. The panel carries the
  // `role="dialog"` + aria-label so callers render plain content inside it.
  //
  // `dismissible` gates BOTH the scrim and Escape. Set it false when the dialog must
  // be acknowledged (e.g. the one-time API-key plaintext reveal — CLAUDE.md 原则7):
  // there is then no scrim and Escape is ignored, so the only exit is an explicit
  // action the caller wires up.
  // `wide` widens the panel from the default max-w-lg to max-w-3xl, for content
  // that reads better with room (e.g. a multi-line prompt preview). The utility
  // is appended so it overrides the @apply max-w-lg baked into .modal-panel.
  // `header` + `footer` (both optional, either one switches it on) make a fixed-height
  // dialog: the header and footer stay put and `children` is the ONE scroll area, so
  // opening a fold or filtering a list never changes the dialog's size or hides its buttons.
  // `fit` keeps that layout but sizes the panel to its content (up to the same cap) instead
  // of a fixed height. Use it for short wizards and forms with no tabs, filters or search.
  let {
    label,
    closeLabel,
    onclose,
    dismissible = true,
    wide = false,
    fit = false,
    height = 'h-[min(46rem,calc(100dvh-2rem))]',
    header,
    footer,
    children,
  }: {
    label: string;
    /** The already translated accessible name of the scrim button (the dialog is library code, it has no i18n). */
    closeLabel: string;
    onclose: () => void;
    dismissible?: boolean;
    wide?: boolean;
    fit?: boolean;
    /** The fixed height of a header + footer dialog, as one whole `h-[min(…,calc(100dvh-2rem))]` class (whole so Tailwind finds it). Unused with `fit`. */
    height?: string;
    header?: Snippet;
    footer?: Snippet;
    children: Snippet;
  } = $props();

  let panel = $state<HTMLDivElement | null>(null);
  const fixed = $derived(header !== undefined || footer !== undefined);

  const self = Symbol('modal');

  function onKeydown(e: KeyboardEvent): void {
    if (dismissible && e.key === 'Escape' && openDialogs[openDialogs.length - 1] === self) {
      e.stopPropagation();
      onclose();
    }
  }

  // Lock background scroll and move focus into the panel while the modal is open; the scroll
  // lock is restored and focus goes back to whatever opened it when it unmounts.
  $effect(() => {
    const previousOverflow = document.body.style.overflow;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.style.overflow = 'hidden';
    openDialogs.push(self);
    panel?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      const at = openDialogs.indexOf(self);
      if (at >= 0) openDialogs.splice(at, 1);
      if (opener?.isConnected) opener.focus();
    };
  });
</script>

<svelte:window onkeydown={onKeydown} />

<div class="modal-backdrop">
  {#if dismissible}
    <!-- A real button (not a click-handler on the scrim div) keeps this keyboard-
         reachable and a11y-clean; it sits behind the panel and fills the backdrop. -->
    <button
      type="button"
      class="modal-scrim"
      data-testid="modal-scrim"
      aria-label={closeLabel}
      onclick={onclose}
    ></button>
  {/if}
  <div
    bind:this={panel}
    class={`modal-panel${wide ? ' max-w-3xl' : ''}${
      fixed
        ? ` flex ${
            fit ? 'max-h-[min(46rem,calc(100dvh-2rem))]' : height
          } flex-col overflow-hidden p-0`
        : ''
    }`}
    role="dialog"
    aria-modal="true"
    aria-label={label}
    tabindex="-1"
  >
    {#if fixed}
      {#if header}
        <div class="shrink-0 px-5 pb-2 pt-5" data-testid="modal-header">{@render header()}</div>
      {/if}
      <div class="min-h-0 flex-1 overflow-y-auto px-5 py-2" data-testid="modal-body">
        {@render children()}
      </div>
      {#if footer}
        <div class="shrink-0 border-t border-border-hair px-5 py-3" data-testid="modal-footer">
          {@render footer()}
        </div>
      {/if}
    {:else}
      {@render children()}
    {/if}
  </div>
</div>
