<script lang="ts">
  import { clientIcon, providerIcon } from './icons.js';

  // A provider or client logo on a small white disc with a 1px ring: logos drawn in different
  // styles (a tile, a bare line mark) then read as one size. No logo → a grey monogram disc.
  // Decorative: the name always sits beside it, so it is hidden from screen readers.
  let {
    kind,
    name,
    size = 'md',
  }: {
    kind: 'provider' | 'client';
    /** A provider id (`openai-codex`) or a client id / name (`claude_cli`, "Claude Code"). */
    name: string | null | undefined;
    size?: 'sm' | 'md' | 'lg';
  } = $props();

  const icon = $derived(kind === 'provider' ? providerIcon(name) : clientIcon(name));

  // Disc 20 / 24 / 32 px; the glyph is about 58% of it.
  const DISC = { sm: 'size-5', md: 'size-6', lg: 'size-8' } as const;
  const GLYPH = { sm: 'size-3', md: 'size-3.5', lg: 'size-[1.125rem]' } as const;
  const LETTER = { sm: 'text-caption', md: 'text-caption', lg: 'text-body' } as const;
</script>

<span
  data-ui="brand-icon"
  data-kind={kind}
  data-fallback={icon.src ? undefined : 'true'}
  class="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full ring-1 ring-border-frame {DISC[
    size
  ]} {icon.src ? 'bg-surface' : 'bg-canvas'}"
  aria-hidden="true"
>
  {#if icon.src}
    <img
      src={icon.src}
      alt=""
      class="{GLYPH[size]} object-contain"
      loading="lazy"
      decoding="async"
    />
  {:else if icon.glyph === 'client'}
    <!-- A terminal window: the neutral mark for a client we cannot name. -->
    <svg
      class="{GLYPH[size]} text-ink-muted"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
      stroke-linejoin="round"
      data-testid="client-glyph"
    >
      <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" />
      <path d="m5 6.5 2 1.5-2 1.5M8.75 10h2.25" />
    </svg>
  {:else}
    <span class="{LETTER[size]} font-semibold leading-none text-ink-muted">{icon.monogram}</span>
  {/if}
</span>
