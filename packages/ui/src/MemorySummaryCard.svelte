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
  import { memorySummaryBlocks } from './memory.js';

  // The project summary of one memory space: ONE card, edit and delete in its header. The text
  // keeps its own paragraphs and list lines; a plain block of three or more sentences is
  // listed one sentence per item (a wall of text is unreadable), in 1 / 2 / 3 columns by the
  // card's width. The gateway rewrites the summary in place, so the number is "updated N
  // times", never a "version". Archived summaries sit under a muted "Earlier versions"
  // heading only when the page asks for them (status filter = all).
  let {
    reflections,
    labels,
    formatNumber,
    formatTime,
    onEdit,
    onDelete,
    showPrevious = false,
    loading = false,
    locale = 'en',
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
    /** The language of the text, for finding sentence ends. */
    locale?: string;
    span?: { base?: number; md?: number; lg?: number; xl?: number; xxl?: number };
    testid?: string;
  } = $props();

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

{#snippet blocks(text: string, muted: boolean)}
  <div
    class="flex flex-col gap-3 {muted ? 'text-ink-muted' : 'text-ink-body'}"
    data-testid={muted ? undefined : 'memory-summary-body'}
  >
    {#each memorySummaryBlocks(text, locale) as block, at (at)}
      {#if block.type === 'list'}
        <ul class="m-0 list-none p-0 @min-[60rem]:columns-2 @min-[110rem]:columns-3 @min-[60rem]:gap-x-12">
          {#each block.items as item, index (index)}
            <li
              class="relative mb-2 break-inside-avoid pl-4 text-body leading-6 [overflow-wrap:anywhere] before:absolute before:top-[0.6rem] before:left-0 before:size-1 before:rounded-full before:bg-ink-faint"
            >
              {item}
            </li>
          {/each}
        </ul>
      {:else}
        <p class="whitespace-pre-wrap break-words text-body leading-6">{block.text}</p>
      {/if}
    {/each}
  </div>
{/snippet}

<Card
  title={labels.title}
  {meta}
  actions={current && (onEdit || onDelete) ? actions : undefined}
  padding={!current && !loading ? 'none' : 'md'}
  {span}
  {testid}
>
  {#if loading && !current}
    <!-- Grey text lines in the card's final shape; the status is named once, for screen readers. -->
    <div
      class="flex flex-col gap-3"
      role="status"
      aria-label={labels.loading}
      data-testid="memory-summary-skeleton"
    >
      <div class="h-6 w-full animate-pulse rounded bg-neutral-soft" aria-hidden="true"></div>
      <div class="h-6 w-11/12 animate-pulse rounded bg-neutral-soft" aria-hidden="true"></div>
      <div class="h-6 w-2/3 animate-pulse rounded bg-neutral-soft" aria-hidden="true"></div>
    </div>
  {:else if !current}
    <EmptyState title={labels.empty} description={labels.emptyHelp} />
  {:else}
    {@render blocks(current.text, false)}
    {#if showPrevious && previous.length > 0}
      <div class="mt-6 flex flex-col gap-4 border-t border-border-hair pt-4">
        <h3 class="text-label text-ink-muted">{labels.previous}</h3>
        {#each previous as old (old.id)}
          <div class="flex flex-col gap-1.5" data-testid="memory-summary-previous">
            <p class="text-caption text-ink-muted">
              <span class="badge-neutral">{labels.archived}</span>
              <span class="ml-2">{formatTime(old.updatedAt)}</span>
            </p>
            {@render blocks(old.text, true)}
          </div>
        {/each}
      </div>
    {/if}
  {/if}
</Card>
