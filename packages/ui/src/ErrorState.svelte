<script lang="ts">
  import type { Snippet } from 'svelte';

  // Full-page error body shared by the admin and portal `+error.svelte`: the status
  // code, a plain-language explanation, and the way out. It renders inside the app
  // shell, so the sidebar / top nav stay available.
  let {
    status,
    title,
    message,
    primary,
    secondary,
  }: {
    status: number | string;
    title: string;
    message: string;
    /** The main way out (a link back to the module entry page). */
    primary?: Snippet;
    /** A quieter second way out (a link to the overview). */
    secondary?: Snippet;
  } = $props();
</script>

<section class="flex flex-col items-start gap-3 px-4 py-16 md:px-8" data-testid="error-state">
  <p class="text-display font-semibold tabular-nums text-ink-faint" data-testid="error-status">
    {status}
  </p>
  <h1 class="page-title">{title}</h1>
  <p class="section-desc max-w-prose">{message}</p>
  {#if primary || secondary}
    <div class="mt-2 flex flex-wrap items-center gap-3">
      {#if primary}{@render primary()}{/if}
      {#if secondary}{@render secondary()}{/if}
    </div>
  {/if}
</section>
