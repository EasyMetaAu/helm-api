<script lang="ts" module>
  import type { Snippet } from 'svelte';

  export type Fact = {
    label: string;
    value?: string | number | null;
    /** Custom value markup (counts as a value). */
    content?: Snippet;
    mono?: boolean;
    /** Never shortened; wraps only after a `/`. */
    whole?: boolean;
    /** Shorten a long value to head…tail even when it is not `mono`. */
    shorten?: boolean;
    emphasis?: boolean;
    copy?: boolean;
    href?: string;
    title?: string;
    testid?: string;
    /** Test id of the link, or of the plain text when the fact has no link. */
    valueTestid?: string;
  };
</script>

<script lang="ts">
  import { shortenIdentifier } from './identifier.js';

  // The one label/value implementation: label on the left (13px, muted), value on the
  // right (14px, weight 500), one 32px row per fact. `grid` flows rows into as many
  // columns as the width allows (3-4 at 1440, 1 on a phone, more on an ultrawide); `rows`
  // is one full-width column with a hairline between rows, for long values.
  //
  // A fact with no value (null, undefined or "") is omitted, never shown as a dash; 0 is a
  // value. A long `mono` identifier (or any value with `shorten`) is shortened for the eye
  // and keeps the whole text in `title`; `copy` adds a copy button for the full text.
  // `whole` is for values that are decision-relevant (a model name): never shortened, and
  // if the column is too narrow it may only wrap after a `/`. `emphasis` makes the row
  // stand out (a total).

  // Identifiers longer than this are shortened to head…tail.
  const LONG_ID = 24;

  let {
    items,
    layout = 'grid',
    min = '17rem',
    alignLabels = false,
    copyLabel = 'Copy',
    testid,
  }: {
    items: Fact[];
    layout?: 'grid' | 'rows';
    /** Smallest column width of the `grid` layout. */
    min?: string;
    /**
     * Every row gets the same label column (6 to 10rem), so the values start at one x even when
     * one label is much longer than the rest. Without it a row sizes its own label column.
     */
    alignLabels?: boolean;
    copyLabel?: string;
    testid?: string;
  } = $props();

  const hasValue = (fact: Fact): boolean =>
    fact.content !== undefined ||
    (fact.value !== null && fact.value !== undefined && fact.value !== '');

  const facts = $derived(items.filter(hasValue));

  function shown(fact: Fact): { text: string; full: string } {
    const full = String(fact.value ?? '');
    const shortened = (fact.mono || fact.shorten) && !fact.whole && full.length > LONG_ID;
    return { text: shortened ? shortenIdentifier(full, 12, 4) : full, full };
  }

  let copiedLabel = $state<string | null>(null);

  async function copy(fact: Fact): Promise<void> {
    await navigator.clipboard?.writeText(shown(fact).full);
    copiedLabel = fact.label;
    setTimeout(() => {
      if (copiedLabel === fact.label) copiedLabel = null;
    }, 1500);
  }
</script>

{#snippet text(value: string, fact: Fact)}
  {#if fact.whole}
    {#each value.split('/') as part, index (index)}{#if index > 0}/<wbr />{/if}{part}{/each}
  {:else}
    {value}
  {/if}
{/snippet}

{#if facts.length > 0}
  <dl
    data-ui="fact-grid"
    data-layout={layout}
    data-labels={alignLabels ? 'aligned' : undefined}
    data-testid={testid}
    class="fact-grid"
    style:--fact-min={min}
  >
    {#each facts as fact (fact.label)}
      {@const view = fact.content ? null : shown(fact)}
      <div
        class="fact-row"
        data-testid={fact.testid}
        data-emphasis={fact.emphasis ? 'true' : undefined}
      >
        <dt class="fact-label">{fact.label}</dt>
        <dd class="fact-value">
          {#if fact.content}
            {@render fact.content()}
          {:else if view}
            {#if fact.href}
              <a
                href={fact.href}
                data-testid={fact.valueTestid}
                title={fact.title ?? (view.text !== view.full ? view.full : undefined)}
                class="link-inline break-words {fact.mono ? 'font-mono' : ''}"
                >{@render text(view.text, fact)}</a
              >
            {:else}
              <span
                data-testid={fact.valueTestid}
                title={fact.title ?? (view.text !== view.full ? view.full : undefined)}
                class="break-words {fact.mono ? 'font-mono' : ''}"
                >{@render text(view.text, fact)}</span
              >
            {/if}
            {#if fact.copy}
              <button
                type="button"
                class="btn-icon -my-1 ml-1 align-middle"
                aria-label={copyLabel}
                onclick={() => copy(fact)}
              >
                <svg
                  viewBox="0 0 20 20"
                  class="size-4"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.6"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  {#if copiedLabel === fact.label}
                    <path d="m4.5 10.5 3.5 3.5 7.5-8" />
                  {:else}
                    <rect x="7" y="7" width="9" height="9" rx="1.5" />
                    <path
                      d="M13 7V5.5A1.5 1.5 0 0 0 11.5 4h-6A1.5 1.5 0 0 0 4 5.5v6A1.5 1.5 0 0 0 5.5 13H7"
                    />
                  {/if}
                </svg>
              </button>
            {/if}
          {/if}
        </dd>
      </div>
    {/each}
  </dl>
{/if}
