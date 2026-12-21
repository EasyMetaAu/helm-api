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
    phoneLines = false,
    loading = false,
    withTone = false,
    withGroups = false,
    menuOnlyFor,
  }: {
    rows?: Row[];
    withHref?: boolean;
    withMenu?: boolean;
    withCell?: boolean;
    onMore?: () => void;
    onmenu?: (id: string) => void;
    onRowClick?: (row: Row) => void;
    stackBelow?: 'default' | 'mid' | 'compact';
    phoneLines?: boolean;
    loading?: boolean;
    withTone?: boolean;
    withGroups?: boolean;
    /** Only this row gets a ⋯ menu (the others have nothing to offer). */
    menuOnlyFor?: string;
  } = $props();
</script>

{#snippet cell(row: Row, column: { id: string })}
  <span data-testid="cell-{column.id}-{row.id}">{(row as Record<string, unknown>)[column.id]}</span>
{/snippet}
{#snippet menu(row: Row)}
  <button type="button" class="menu-item" onclick={() => onmenu?.(row.id)}>Edit {row.name}</button>
{/snippet}
{#snippet groupHeader(key: string, count: number)}
  <span data-testid="group-{key}">{key} · {count}</span>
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
  rowMenuTestid={() => 'menu-trigger'}
  rowMenuPanelTestid={() => 'menu-panel'}
  rowHasMenu={menuOnlyFor ? (row: Row) => row.id === menuOnlyFor : undefined}
  rowTestid={(row: Row) => `row-${row.id}`}
  rowTone={withTone ? (row: Row) => (row.id === 'a' ? 'selected' : 'muted') : undefined}
  groupBy={withGroups ? (row: Row) => row.status : undefined}
  groupHeader={withGroups ? groupHeader : undefined}
  {onMore}
  {stackBelow}
  {phoneLines}
  {loading}
  {empty}
  testid="table-under-test"
/>
