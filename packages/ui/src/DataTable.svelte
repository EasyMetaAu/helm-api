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
  //  - `groupBy` + `groupHeader`: a quiet header row before each run of rows that share a
  //    key (vendor, status). The rows must already be sorted by it. The header is not a
  //    link and not a tab stop; it spans every column.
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
    rowMenuPanelTestid,
    rowMenuClass = 'w-48',
    rowHasMenu,
    rowTestid,
    rowTone,
    groupBy,
    groupHeader,
    groupTestid,
    onMore,
    empty,
    stackBelow = 'default',
    phoneLines = false,
    valign = 'center',
    loading = false,
    testid,
  }: {
    columns: DataColumn[];
    rows: T[];
    rowKey: (row: T) => string;
    /** The row's page. A row that returns `undefined` has no page of its own (see `onRowClick`). */
    rowHref?: (row: T) => string | undefined;
    /** Called with the row when it is activated and it has no `rowHref` (opens a dialog). */
    onRowClick?: (row: T) => void;
    /** Cell content. Without it a cell shows `row[column.id]` as text. */
    cell?: Snippet<[T, DataColumn]>;
    /** Menu items for a row (`menu-item` / `menu-item-danger` buttons). */
    rowMenu?: Snippet<[T]>;
    rowMenuLabel?: string;
    rowMenuTestid?: (row: T) => string | undefined;
    /** Test id of the element that holds the menu items (the panel). */
    rowMenuPanelTestid?: (row: T) => string | undefined;
    /** Width and other classes of the menu panel. */
    rowMenuClass?: string;
    /** A row with nothing to offer returns false: its menu cell stays, the ⋯ does not. */
    rowHasMenu?: (row: T) => boolean;
    rowTestid?: (row: T) => string | undefined;
    /** Marks one row as the answer (`selected`) or as ruled out (`muted`). */
    rowTone?: (row: T) => 'selected' | 'muted' | undefined;
    /** Group key of a row; a header row is drawn where the key changes. */
    groupBy?: (row: T) => string;
    /** Content of a group header: the key and how many rows follow it. */
    groupHeader?: Snippet<[string, number]>;
    groupTestid?: string;
    onMore?: () => void;
    /** Shown instead of the table when there are no rows (use `EmptyState`). */
    empty?: Snippet;
    /** Frame width at which rows become a real table: `default` 64rem, `mid` 60rem, `compact` 40rem. */
    stackBelow?: 'default' | 'mid' | 'compact';
    /** Below table width, render each row as two lines (primary cell, then the rest inline) instead of captioned cards. */
    phoneLines?: boolean;
    /** `top` starts every cell on the row's first line (rows of text with a ⋯ menu); `center` is the default. */
    valign?: 'center' | 'top';
    loading?: boolean;
    testid?: string;
  } = $props();

  // Group header rows: where the key changes, and how many rows the group holds.
  const groupAt = $derived.by(() => {
    const out = new Map<number, { key: string; count: number }>();
    if (!groupBy || !groupHeader) return out;
    let head: { key: string; count: number } | undefined;
    rows.forEach((row, i) => {
      const key = groupBy(row);
      if (!head || head.key !== key) {
        head = { key, count: 0 };
        out.set(i, head);
      }
      head.count += 1;
    });
    return out;
  });
  const columnCount = $derived(columns.length + (rowMenu ? 1 : 0));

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
    data-valign={valign === 'top' ? 'top' : undefined}
    aria-busy={loading ? 'true' : undefined}
    class="cards-table-frame ui-data-table {stackBelow === 'default' ? '' : stackBelow} {phoneLines
      ? 'phone-lines'
      : ''}"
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
        {#each rows as row, i (rowKey(row))}
          {@const group = groupAt.get(i)}
          {#if group && groupHeader}
            <tr data-group-row data-testid={groupTestid}>
              <td colspan={columnCount} style="grid-column: 1 / -1">
                {@render groupHeader(group.key, group.count)}
              </td>
            </tr>
          {/if}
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
                data-wide={column.wide ? 'true' : undefined}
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
                {#if rowHasMenu?.(row) ?? true}
                  <RowMenu
                    label={rowMenuLabel}
                    testid={rowMenuTestid?.(row)}
                    panelTestid={rowMenuPanelTestid?.(row)}
                    class={rowMenuClass}
                  >
                    {@render rowMenu(row)}
                  </RowMenu>
                {/if}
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
