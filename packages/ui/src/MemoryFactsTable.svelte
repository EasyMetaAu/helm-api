<script lang="ts" module>
  export type MemoryFactRow = {
    id: string;
    subject: string;
    text: string;
    importance: number;
    status: 'active' | 'archived' | 'pruned';
    /** Replaced by a newer fact on the same subject (still stored as active). */
    superseded: boolean;
    pinned?: boolean;
    /** The key holder turned this subject off. */
    disabled?: boolean;
    /** How the fact was made: `saved`, `correction`, anything else is "learned"; null/absent = unknown. */
    source?: string | null;
    /** When it was learned (or last changed). */
    at: string | null;
  };
  export type MemoryFactStatusFilter = 'active' | 'superseded' | 'archived' | 'pruned' | 'all';
  export type MemoryFactsLabels = {
    subject: string;
    content: string;
    importance: string;
    status: string;
    menu: string;
    pinned: string;
    importanceWords: { low: string; normal: string; high: string };
    statusWords: { active: string; superseded: string; archived: string; pruned: string };
    sourceWords: { saved: string; correction: string; learned: string; disabled: string };
  };
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { DataColumn } from './data-table.js';
  import DataTable from './DataTable.svelte';
  import { hasUniformImportance, importanceLevel } from './memory.js';

  // The remembered facts of one memory space. Subject (a chip that wraps, never cut off),
  // the fact (3 lines) with a muted "where from · when" line, then Importance and Status ONLY
  // when they tell the rows apart: a column where every row says the same thing is noise.
  // The whole row opens the fact. Rows load as you scroll (the page passes `onMore`).
  let {
    rows,
    statusFilter,
    labels,
    formatTime,
    onOpen,
    rowMenu,
    onMore,
    loading = false,
    empty,
    phoneLines = false,
    testid = 'fact-list',
  }: {
    rows: MemoryFactRow[];
    statusFilter: MemoryFactStatusFilter;
    labels: MemoryFactsLabels;
    formatTime: (iso: string) => string;
    onOpen?: (row: MemoryFactRow) => void;
    rowMenu?: Snippet<[MemoryFactRow]>;
    onMore?: () => void;
    loading?: boolean;
    empty?: Snippet;
    phoneLines?: boolean;
    testid?: string;
  } = $props();

  const showImportance = $derived(!hasUniformImportance(rows));
  const showStatus = $derived(statusFilter !== 'active');

  const columns = $derived<DataColumn[]>([
    { id: 'subject', header: labels.subject, primary: true, width: '16rem' },
    { id: 'text', header: labels.content },
    ...(showImportance
      ? [{ id: 'importance', header: labels.importance, width: 'fit' as const }]
      : []),
    ...(showStatus ? [{ id: 'status', header: labels.status, width: 'fit' as const }] : []),
  ]);

  function statusOf(row: MemoryFactRow): keyof MemoryFactsLabels['statusWords'] {
    return row.status === 'active' && row.superseded ? 'superseded' : row.status;
  }

  function sourceWord(row: MemoryFactRow): string | null {
    if (row.disabled) return labels.sourceWords.disabled;
    if (!row.source) return null;
    if (row.source === 'saved') return labels.sourceWords.saved;
    if (row.source === 'correction') return labels.sourceWords.correction;
    return labels.sourceWords.learned;
  }

  function metaLine(row: MemoryFactRow): string {
    return [sourceWord(row), row.at ? formatTime(row.at) : null].filter(Boolean).join(' · ');
  }
</script>

{#snippet cell(row: MemoryFactRow, column: DataColumn)}
  {#if column.id === 'subject'}
    <span class="inline-flex max-w-full items-start gap-1.5">
      {#if row.pinned}
        <svg
          class="mt-1 h-3.5 w-3.5 shrink-0 text-ink-muted"
          viewBox="0 0 24 24"
          fill="currentColor"
          role="img"
          aria-label={labels.pinned}
        >
          <title>{labels.pinned}</title>
          <path
            d="M16 3a1 1 0 0 1 .7 1.7L15.4 6l1.6 5 2.2 2.2a1 1 0 0 1-.7 1.8H13v6a1 1 0 1 1-2 0v-6H5.5a1 1 0 0 1-.7-1.8L7 11l1.6-5-1.3-1.3A1 1 0 0 1 8 3h8Z"
          />
        </svg>
      {/if}
      <span class="subject-chip" data-testid="fact-subject">{row.subject || '—'}</span>
    </span>
  {:else if column.id === 'text'}
    <span class="flex min-w-[14rem] flex-col gap-1 whitespace-normal">
      <span class="line-clamp-3 break-words text-ink-body" data-testid="fact-text">{row.text}</span>
      {#if metaLine(row)}
        <span class="text-caption text-ink-muted" data-testid="fact-meta">{metaLine(row)}</span>
      {/if}
    </span>
  {:else if column.id === 'importance'}
    <span class="text-ink-muted">{labels.importanceWords[importanceLevel(row.importance)]}</span>
  {:else}
    {@const status = statusOf(row)}
    {#if status === 'active'}
      <span class="status-dot status-dot-success" data-testid="fact-status"
        >{labels.statusWords.active}</span
      >
    {:else}
      <span class="badge-neutral" data-testid="fact-status">{labels.statusWords[status]}</span>
    {/if}
  {/if}
{/snippet}

<DataTable
  {columns}
  {rows}
  rowKey={(row) => row.id}
  {cell}
  onRowClick={onOpen}
  {rowMenu}
  rowMenuLabel={labels.menu}
  rowMenuTestid={() => 'fact-menu'}
  rowTestid={() => 'fact-row'}
  {onMore}
  {loading}
  {empty}
  stackBelow="mid"
  {phoneLines}
  {testid}
/>
