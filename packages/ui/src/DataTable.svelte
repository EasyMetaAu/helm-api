<script lang="ts" generics="T">
  import type { Snippet } from 'svelte';
  import type { DataColumn } from './data-table.js';
  import InfiniteSentinel from './InfiniteSentinel.svelte';
  import RowMenu from './RowMenu.svelte';

  // The one table of the product: a framed `.cards-table`. Wide enough, it is an ordinary
  // table; narrower than the frame needs, every row stacks into label / value pairs (the
  // label is the column header). Measured on the FRAME, not the viewport.
  //
  //  - `rowHref`: the whole row is a link. The primary cell carries a real `<a>` (middle
  //    click and copy-link work); a click anywhere else on the row, and Enter or Space on the
  //    focused row, follow it. Controls inside the row (a ⋯ menu, a checkbox) keep their own
  //    click. The row is ONE tab stop.
  //  - `onRowClick`: for a row that opens a dialog instead of a page. The whole row reports
  //    itself (click, Enter, Space), controls inside the row keep their own click, and the
  //    row is one tab stop. `rowHref` wins when both are given.
  //  - `rowMenu`: the shared ⋯ menu as the last cell. Row actions live there; a row has no
  //    inline buttons. Destructive items go last.
  //  - `onMore`: infinite scroll through the shared sentinel. No "load more" button.
  //  - `hideBelow` on a column: see DataColumn.
  let {
    columns,
    rows,
    rowKey,
    rowHref,
    onRowClick,
    cell,
    rowMenu,
    rowMenuLabel = 'More actions',
    rowMenuTestid,
    rowTestid,
    rowTone,
    onMore,
    empty,
    stackBelow = 'default',
    loading = false,
    testid,
  }: {
    columns: DataColumn[];
    rows: T[];
    rowKey: (row: T) => string;
    rowHref?: (row: T) => string;
    /** Called with the row when it is activated and it has no `rowHref` (opens a dialog). */
    onRowClick?: (row: T) => void;
    /** Cell content. Without it a cell shows `row[column.id]` as text. */
    cell?: Snippet<[T, DataColumn]>;
    /** Menu items for a row (`menu-item` / `menu-item-danger` buttons). */
    rowMenu?: Snippet<[T]>;
    rowMenuLabel?: string;
    rowMenuTestid?: (row: T) => string | undefined;
    rowTestid?: (row: T) => string | undefined;
    /** Marks one row as the answer (`selected`) or as ruled out (`muted`). */
    rowTone?: (row: T) => 'selected' | 'muted' | undefined;
    onMore?: () => void;
    /** Shown instead of the table when there are no rows (use `EmptyState`). */
    empty?: Snippet;
    /** Frame width at which rows become a real table: `default` 64rem, `mid` 60rem, `compact` 40rem. */
    stackBelow?: 'default' | 'mid' | 'compact';
    loading?: boolean;
    testid?: string;
  } = $props();

  const primaryId = $derived((columns.find((c) => c.primary) ?? columns[0])?.id);

  const alignClass = (column: DataColumn): string =>
    column.align === 'end' ? 'table-mode:text-right' : '';
  const widthClass = (column: DataColumn): string =>
    column.width === 'fit' ? 'table-mode:w-px table-mode:whitespace-nowrap' : '';
  const widthStyle = (column: DataColumn): string | undefined =>
    column.width && column.width !== 'fit' && column.width !== 'grow'
      ? `width: ${column.width}`
      : undefined;

  const INTERACTIVE = 'a, button, input, select, textarea, label, summary, [role="menuitem"]';

  function follow(row: HTMLElement, event?: MouseEvent): void {
    const link = row.querySelector<HTMLAnchorElement>('a[data-row-link]');
    if (!link) return;
    if (event) {
      link.dispatchEvent(
        new MouseEvent('click', {
          bubbles: true,
          cancelable: true,
          button: event.button,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
        }),
      );
    } else link.click();
  }

  function onrowclick(event: MouseEvent, row: T, linked: boolean): void {
    const target = event.target as Element | null;
    if (target?.closest(INTERACTIVE)) return;
    if (linked) follow(event.currentTarget as HTMLElement, event);
    else onRowClick?.(row);
  }

  function onrowkeydown(event: KeyboardEvent, row: T, linked: boolean): void {
    if (event.target !== event.currentTarget) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (linked) follow(event.currentTarget as HTMLElement);
    else onRowClick?.(row);
  }
</script>

{#if rows.length === 0 && !loading && empty}
  {@render empty()}
{:else}
  <div
    data-ui="data-table"
    data-testid={testid}
    aria-busy={loading ? 'true' : undefined}
    class="cards-table-frame ui-data-table {stackBelow === 'default' ? '' : stackBelow}"
  >
    <table class="cards-table">
      <thead>
        <tr>
          {#each columns as column (column.id)}
            <th
              scope="col"
              data-hide-below={column.hideBelow}
              style={widthStyle(column)}
              class="bg-canvas px-3 py-2 text-left text-caption font-medium text-ink-muted {alignClass(
                column,
              )} {widthClass(column)}">{column.header}</th
            >
          {/each}
          {#if rowMenu}
            <th scope="col" class="w-px bg-canvas px-3 py-2"
              ><span class="sr-only">{rowMenuLabel}</span></th
            >
          {/if}
        </tr>
      </thead>
      <tbody>
        {#each rows as row (rowKey(row))}
          {@const href = rowHref?.(row)}
          {@const interactive = Boolean(href) || onRowClick !== undefined}
          <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
          <tr
            data-testid={rowTestid?.(row)}
            data-tone={rowTone?.(row)}
            tabindex={interactive ? 0 : undefined}
            class={interactive
              ? 'cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand'
              : ''}
            onclick={interactive ? (event) => onrowclick(event, row, Boolean(href)) : undefined}
            onkeydown={interactive ? (event) => onrowkeydown(event, row, Boolean(href)) : undefined}
          >
            {#each columns as column (column.id)}
              <td
                data-label={column.header}
                data-hide-below={column.hideBelow}
                style={widthStyle(column)}
                class="{alignClass(column)} {widthClass(column)}"
              >
                {#if href && column.id === primaryId}
                  <a
                    {href}
                    tabindex="-1"
                    data-row-link
                    class="font-medium text-ink hover:underline"
                  >
                    {#if cell}{@render cell(row, column)}{:else}{(row as Record<string, unknown>)[
                        column.id
                      ] ?? ''}{/if}
                  </a>
                {:else if cell}
                  {@render cell(row, column)}
                {:else}
                  {(row as Record<string, unknown>)[column.id] ?? ''}
                {/if}
              </td>
            {/each}
            {#if rowMenu}
              <td class="table-mode:w-px table-mode:text-right">
                <RowMenu label={rowMenuLabel} testid={rowMenuTestid?.(row)} class="w-48">
                  {@render rowMenu(row)}
                </RowMenu>
              </td>
            {/if}
          </tr>
        {/each}
      </tbody>
    </table>
  </div>
  {#if onMore}
    <InfiniteSentinel onvisible={onMore} watch={rows.length} />
  {/if}
{/if}
