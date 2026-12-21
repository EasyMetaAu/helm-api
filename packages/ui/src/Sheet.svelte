<script lang="ts">
  import type { Snippet } from 'svelte';

  // Bottom sheet for phones: a scrim, a panel docked to the bottom edge (rounded top,
  // safe-area padding, at most 88dvh) with ONE vertical scroll area under a fixed header.
  // Escape, the scrim and the close button all dismiss it; background scroll is locked
  // while it is open and restored on close. Content is whatever the caller renders.
  let {
    label,
    closeLabel,
    onclose,
    children,
  }: {
    /** Accessible name of the dialog, also shown as its title. */
    label: string;
    closeLabel: string;
    onclose: () => void;
    children: Snippet;
  } = $props();

  let panel = $state<HTMLDivElement | null>(null);

  function onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onclose();
    }
  }

  $effect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panel?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  });
</script>

<svelte:window onkeydown={onKeydown} />

<div class="fixed inset-0 z-50 flex items-end justify-center">
  <button
    type="button"
    class="absolute inset-0 cursor-default bg-slate-900/40"
    data-testid="sheet-scrim"
    aria-hidden="true"
    tabindex="-1"
    onclick={onclose}
  ></button>
  <div
    bind:this={panel}
    role="dialog"
    aria-modal="true"
    aria-label={label}
    tabindex="-1"
    class="relative flex max-h-[88dvh] w-full flex-col rounded-t-lg border border-b-0 border-border bg-surface outline-none"
  >
    <div class="flex h-12 shrink-0 items-center justify-between px-4">
      <h2 class="text-heading font-semibold text-ink">{label}</h2>
      <button
        type="button"
        class="-mr-2 flex h-11 w-11 items-center justify-center rounded-control text-ink-muted hover:bg-canvas hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        aria-label={closeLabel}
        onclick={onclose}
      >
        <svg
          class="h-5 w-5"
          fill="none"
          viewBox="0 0 24 24"
          stroke-width="1.8"
          stroke="currentColor"
          aria-hidden="true"
        >
          <path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" />
        </svg>
      </button>
    </div>
    <div class="min-h-0 flex-1 overflow-y-auto px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      {@render children()}
    </div>
  </div>
</div>
