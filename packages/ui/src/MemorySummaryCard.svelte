<script lang="ts" module>
  export type MemorySummary = {
    id: string;
    text: string;
    version: number;
    updatedAt: string;
    status: 'active' | 'archived';
  };
  export type MemorySummaryLabels = {
    title: string;
    /** A template with `{time}` and `{count}`: "Last updated {time} · updated {count} times". */
    meta: string;
    edit: string;
    delete: string;
    previous: string;
    empty: string;
    emptyHelp: string;
    archived: string;
    loading: string;
  };
</script>

<script lang="ts">
  import Card from './Card.svelte';
  import EmptyState from './EmptyState.svelte';
  import { memoryParagraphs } from './memory.js';

  // The project summary of one memory space: ONE card, the current text as paragraphs (two
  // columns from 64rem of card width, so a short summary is not one thin line across the
  // page), edit and delete in the card header. The gateway rewrites the summary in place, so
  // the number is "updated N times", never a "version". Archived summaries sit under a muted
  // "Earlier versions" heading only when the page asks for them (status filter = all).
  let {
    reflections,
    labels,
    formatNumber,
    formatTime,
    onEdit,
    onDelete,
    showPrevious = false,
    loading = false,
    span,
    testid,
  }: {
    reflections: MemorySummary[];
    labels: MemorySummaryLabels;
    formatNumber: (value: number) => string;
    formatTime: (iso: string) => string;
    onEdit?: (summary: MemorySummary) => void;
    onDelete?: (summary: MemorySummary) => void;
    showPrevious?: boolean;
    loading?: boolean;
    span?: { base?: number; md?: number; lg?: number; xl?: number; xxl?: number };
    testid?: string;
  } = $props();

  // Above this many characters the text flows into two columns on a wide card (one long
  // paragraph would otherwise leave the right half of the card empty); shorter stays one column.
  const LONG_SUMMARY = 400;

  const current = $derived(reflections.find((r) => r.status === 'active') ?? reflections[0]);
  const previous = $derived(reflections.filter((r) => r !== current));
  const meta = $derived(
    current
      ? labels.meta
          .replace('{time}', formatTime(current.updatedAt))
          .replace('{count}', formatNumber(current.version))
      : undefined,
  );
</script>

{#snippet actions()}
  {#if current && onEdit}
    <button type="button" class="btn-secondary" onclick={() => onEdit(current)}>{labels.edit}</button
    >
  {/if}
  {#if current && onDelete}
    <button type="button" class="btn-quiet-danger" onclick={() => onDelete(current)}
      >{labels.delete}</button
    >
  {/if}
{/snippet}

{#snippet paragraphs(text: string, muted: boolean)}
  <div
    class={text.length > LONG_SUMMARY ? '@min-[64rem]:columns-2 @min-[64rem]:gap-12' : ''}
    data-testid={muted ? undefined : 'memory-summary-body'}
  >
    {#each memoryParagraphs(text) as paragraph, at (at)}
      <p
        class="mb-3 whitespace-pre-wrap break-words text-body leading-6 last:mb-0 {muted
          ? 'text-ink-muted'
          : 'text-ink-body'}"
      >
        {paragraph}
      </p>
    {/each}
  </div>
{/snippet}

<Card title={labels.title} {meta} actions={current && (onEdit || onDelete) ? actions : undefined} {span} {testid}>
  {#if loading && !current}
    <p class="text-body text-ink-muted" role="status">{labels.loading}</p>
  {:else if !current}
    <EmptyState title={labels.empty} description={labels.emptyHelp} />
  {:else}
    {@render paragraphs(current.text, false)}
    {#if showPrevious && previous.length > 0}
      <div class="mt-6 flex flex-col gap-4 border-t border-border-hair pt-4">
        <h3 class="text-label text-ink-muted">{labels.previous}</h3>
        {#each previous as old (old.id)}
          <div class="flex flex-col gap-1.5" data-testid="memory-summary-previous">
            <p class="text-caption text-ink-muted">
              <span class="badge-neutral">{labels.archived}</span>
              <span class="ml-2">{formatTime(old.updatedAt)}</span>
            </p>
            {@render paragraphs(old.text, true)}
          </div>
        {/each}
      </div>
    {/if}
  {/if}
</Card>
