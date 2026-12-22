<script lang="ts">
  import type { Snippet } from 'svelte';
  import Popover from '../Popover.svelte';

  // The single account button in the top bar: a person icon (and, when the app has one, a
  // short text such as a key fingerprint) that opens a top-layer popover with everything
  // personal. The menu content is the app's own (`children`).
  let {
    label,
    text,
    testid = 'user-menu',
    children,
  }: {
    /** Accessible name of the button and of the popover. */
    label: string;
    /** Short text next to the icon (the portal's key fingerprint). */
    text?: string;
    testid?: string;
    children: Snippet;
  } = $props();

  let open = $state(false);
</script>

<Popover bind:open {label} class="w-72">
  {#snippet trigger(props)}
    <button
      type="button"
      {...props}
      class="flex h-11 items-center justify-center rounded-control text-ink-muted transition-colors hover:bg-canvas hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand fine:h-9 {text
        ? 'gap-1.5 px-2'
        : 'w-11 fine:w-9'}"
      aria-label={label}
      data-testid={testid}
    >
      <svg
        class="h-6 w-6 shrink-0"
        fill="none"
        viewBox="0 0 24 24"
        stroke-width="1.6"
        stroke="currentColor"
        aria-hidden="true"
      >
        <path
          stroke-linecap="round"
          stroke-linejoin="round"
          d="M17.982 18.725A7.488 7.488 0 0 0 12 15.75a7.488 7.488 0 0 0-5.982 2.975m11.963 0a9 9 0 1 0-11.963 0m11.963 0A8.966 8.966 0 0 1 12 21a8.966 8.966 0 0 1-5.982-2.275M15 9.75a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z"
        />
      </svg>
      {#if text}
        <span class="font-mono text-caption text-ink-body" data-testid="{testid}-text">{text}</span>
      {/if}
    </button>
  {/snippet}
  {@render children()}
</Popover>
