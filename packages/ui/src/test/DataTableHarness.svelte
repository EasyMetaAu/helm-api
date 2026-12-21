<script lang="ts">
  import DataTable from '../DataTable.svelte';

  type Row = { id: string; name: string; status: string; used: number };

  let {
    rows = [
      { id: 'a', name: 'Alpha', status: 'ok', used: 12 },
      { id: 'b', name: 'Beta', status: 'paused', used: 3 },
    ],
    withHref = false,
    withMenu = false,
    withCell = true,
    onMore,
    onmenu,
    onRowClick,
    stackBelow,
    loading = false,
    withTone = false,
  }: {
    rows?: Row[];
    withHref?: boolean;
    withMenu?: boolean;
    withCell?: boolean;
    onMore?: () => void;
    onmenu?: (id: string) => void;
    onRowClick?: (row: Row) => void;
    stackBelow?: 'default' | 'mid' | 'compact';
    loading?: boolean;
    withTone?: boolean;
  } = $props();
</script>

{#snippet cell(row: Row, column: { id: string })}
  <span data-testid="cell-{column.id}-{row.id}">{(row as Record<string, unknown>)[column.id]}</span>
{/snippet}
{#snippet menu(row: Row)}
  <button type="button" class="menu-item" onclick={() => onmenu?.(row.id)}>Edit {row.name}</button>
{/snippet}
{#snippet empty()}<p data-testid="empty">No keys yet.</p>{/snippet}

<DataTable
  columns={[
    { id: 'name', header: 'Name', primary: true },
    { id: 'status', header: 'Status', hideBelow: '40rem' },
    { id: 'used', header: 'Used', align: 'end', width: 'fit' },
  ]}
  {rows}
  rowKey={(row: Row) => row.id}
  rowHref={withHref ? (row: Row) => `/keys/${row.id}` : undefined}
  cell={withCell ? cell : undefined}
  rowMenu={withMenu ? menu : undefined}
  {onRowClick}
  rowMenuLabel="More actions"
  rowTestid={(row: Row) => `row-${row.id}`}
  rowTone={withTone ? (row: Row) => (row.id === 'a' ? 'selected' : 'muted') : undefined}
  {onMore}
  {stackBelow}
  {loading}
  {empty}
  testid="table-under-test"
/>
