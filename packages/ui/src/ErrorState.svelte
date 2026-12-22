<script lang="ts">
  import type { Snippet } from 'svelte';
  import Card from './Card.svelte';
  import { registerCanvasPage } from './canvas.js';

  // Full-page error body shared by the admin and portal `+error.svelte`: the status
  // code, a plain-language explanation, and the way out. It renders inside the app
  // shell, so the sidebar / top nav stay available. v3: one white card, centred on the
  // grey canvas (it registers the canvas like a `Page canvas` does).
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

  $effect(() => registerCanvasPage());
</script>

<div class="flex justify-center px-4 py-12 md:px-8 md:py-20">
  <div class="w-full max-w-xl">
    <Card testid="error-state">
      <div class="flex flex-col items-start gap-3 py-4">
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
      </div>
    </Card>
  </div>
</div>
