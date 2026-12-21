<script lang="ts">
  import { getContext, setContext, type Snippet } from 'svelte';
  import { devWarn } from './dev.js';

  // The ONE box. A panel frames a data surface (a table, a list, a chart, code), the hero
  // band of a detail page, or a status message. Everything else on a page is flat. A panel
  // is not nestable: a box inside a box is the mosaic this system exists to prevent, so
  // nesting warns in development. Use `padding="none"` when the content owns its edges
  // (a table frame).
  let {
    tone = 'default',
    padding = 'md',
    href,
    testid,
    children,
  }: {
    tone?: 'default' | 'info' | 'warn' | 'danger';
    padding?: 'md' | 'none';
    /** Makes the whole panel a link. */
    href?: string;
    testid?: string;
    children: Snippet;
  } = $props();

  const PANEL = 'helm-ui-panel';
  if (getContext(PANEL)) devWarn('@helm/ui Panel: panels cannot nest; make the inner one flat.');
  setContext(PANEL, true);

  const TONES = {
    default: 'border-border-frame bg-surface',
    info: 'border-info/25 bg-info-soft',
    warn: 'border-warning/30 bg-warning-soft',
    danger: 'border-danger/25 bg-danger-soft',
  } as const;

  const classes = $derived(
    `rounded-container border ${TONES[tone]} ${padding === 'md' ? 'p-(--space-panel)' : ''}`,
  );
</script>

{#if href}
  <a {href} data-ui="panel" data-tone={tone} data-testid={testid} class="block {classes}">
    {@render children()}
  </a>
{:else}
  <div data-ui="panel" data-tone={tone} data-testid={testid} class={classes}>
    {@render children()}
  </div>
{/if}
