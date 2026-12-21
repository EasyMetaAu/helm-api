<script lang="ts">
  import DataTable from '../DataTable.svelte';
  import type { DataColumn } from '../data-table.js';
  import {
    describeSelection,
    selectionRows,
    type SelectionLike,
    type SelectionRow,
  } from './selection.js';
  import { selectionColumns } from './trail.js';

  // "Why this account?", answered where the reader is already looking: one plain sentence
  // for the reason and the strategy, then the accounts that were compared. The chosen
  // account is highlighted and listed first, an account that could not be used is muted with
  // its reason in words, and a column nobody measured (quota, first output) is left out.
  // The caller passes its own translator and account naming (privacy alias / pseudonym).
  let {
    selection,
    t,
    accountLabel,
    accountTitle,
    testid = 'account-selection',
  }: {
    selection: SelectionLike;
    t: (key: string, vars?: Record<string, string | number>) => string;
    accountLabel: (account: string) => string;
    /** Hover text for an account (its full identity), when the viewer may see it. */
    accountTitle?: (account: string) => string | undefined;
    testid?: string;
  } = $props();

  const rows = $derived(selectionRows(selection, { t, accountLabel, accountTitle }));
  const sentence = $derived(describeSelection(selection, t));
  const shown = $derived(selectionColumns(selection.candidates));
  const compact = $derived(2 + (shown.quota ? 1 : 0) + (shown.ttft ? 1 : 0) <= 3);
  const columns = $derived<DataColumn[]>([
    // With three columns or fewer the account sizes to its text and the result follows it
    // closely, instead of floating at the far right of a wide page.
    { id: 'account', header: t('Account'), primary: true, ...(compact ? { width: 'fit' } : {}) },
    { id: 'result', header: t('Result') },
    ...(shown.quota ? [{ id: 'quota', header: t('Quota used'), width: '10rem' }] : []),
    ...(shown.ttft ? [{ id: 'ttft', header: t('First output'), align: 'end' as const }] : []),
  ]);

  function quotaTone(percent: number): string {
    return percent >= 95 ? 'bg-danger' : percent >= 80 ? 'bg-warning' : 'bg-ink-faint';
  }
</script>

<div data-testid={testid} class="flex flex-col gap-2">
  <p data-testid="account-selection-summary" class="text-body text-ink-body">{sentence}</p>
  <div class={compact ? 'max-w-3xl' : ''}>
    <DataTable
      {columns}
      {rows}
      rowKey={(row: SelectionRow) => row.key}
      rowTone={(row: SelectionRow) => (row.selected ? 'selected' : row.muted ? 'muted' : undefined)}
      rowTestid={(row: SelectionRow) => (row.selected ? 'selection-chosen' : 'selection-row')}
      stackBelow="compact"
      testid="account-selection-table"
    >
      {#snippet cell(row: SelectionRow, column: DataColumn)}
        {#if column.id === 'account'}
          <span class="break-all" title={row.title}>{row.account}</span>
        {:else if column.id === 'result'}
          {row.result}
        {:else if column.id === 'quota'}
          {#if row.quota !== null}
            <span class="flex items-center gap-2" data-testid="selection-quota">
              <span class="progress-track w-16 shrink-0" aria-hidden="true"
                ><span
                  class="progress-bar block {quotaTone(row.quota)}"
                  style:width="{Math.min(100, row.quota)}%"
                ></span></span
              >
              <span class="tabular-nums">{row.quota}%</span>
            </span>
          {:else}
            <span class="text-ink-faint">—</span>
          {/if}
        {:else}
          <span class="tabular-nums">{row.ttft ?? '—'}</span>
        {/if}
      {/snippet}
    </DataTable>
  </div>
  {#if selection.omitted_candidates > 0}
    <p class="text-caption text-ink-muted">
      {selection.omitted_candidates}
      {t('additional candidates omitted')}
    </p>
  {/if}
</div>
