import { fireEvent, render, screen, within } from '@testing-library/svelte';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DataTableHarness from './test/DataTableHarness.svelte';

type Callback = (entries: Array<{ isIntersecting: boolean }>) => void;
let observers: Callback[] = [];

beforeEach(() => {
  observers = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(cb: Callback) {
        observers.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('DataTable', () => {
  it('is one framed table: data-ui=data-table, a header row and one row per record', () => {
    render(DataTableHarness);
    const frame = screen.getByTestId('table-under-test');
    expect(frame).toHaveAttribute('data-ui', 'data-table');
    expect(frame).toHaveClass('cards-table-frame');
    const table = within(frame).getByRole('table');
    expect(table).toHaveClass('cards-table');
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((th) => th.textContent?.trim()),
    ).toEqual(['Name', 'Status', 'Used']);
    expect(within(table).getAllByRole('row')).toHaveLength(3); // head + 2
  });

  it('labels every cell with its column header so it can stack into label / value rows', () => {
    render(DataTableHarness);
    const row = screen.getByTestId('row-a');
    expect(
      within(row)
        .getAllByRole('cell')
        .map((td) => td.getAttribute('data-label')),
    ).toEqual(['Name', 'Status', 'Used']);
  });

  it('renders cells through the cell snippet, or reads row[column.id] without one', () => {
    const { unmount } = render(DataTableHarness);
    expect(screen.getByTestId('cell-name-a')).toHaveTextContent('Alpha');
    unmount();
    render(DataTableHarness, { withCell: false });
    expect(screen.getByTestId('row-b')).toHaveTextContent('Beta');
    expect(screen.getByTestId('row-b')).toHaveTextContent('paused');
  });

  it('right-aligns numeric columns and sizes a fit column to its content (table mode only)', () => {
    render(DataTableHarness);
    const th = screen.getByRole('columnheader', { name: 'Used' });
    expect(th.getAttribute('class')).toContain('table-mode:text-right');
    expect(th.getAttribute('class')).toContain('table-mode:w-px');
    expect(
      within(screen.getByTestId('row-a')).getAllByRole('cell')[2]?.getAttribute('class'),
    ).toContain('table-mode:text-right');
  });

  it('marks columns that hide below a container width', () => {
    render(DataTableHarness);
    expect(screen.getByRole('columnheader', { name: 'Status' })).toHaveAttribute(
      'data-hide-below',
      '40rem',
    );
    expect(within(screen.getByTestId('row-a')).getAllByRole('cell')[1]).toHaveAttribute(
      'data-hide-below',
      '40rem',
    );
    expect(screen.getByRole('columnheader', { name: 'Name' })).not.toHaveAttribute(
      'data-hide-below',
    );
  });

  it('stackBelow picks which frame width switches to label / value rows', () => {
    const { rerender } = render(DataTableHarness, { stackBelow: 'mid' });
    expect(screen.getByTestId('table-under-test')).toHaveClass('mid');
    rerender({ stackBelow: 'compact' });
    expect(screen.getByTestId('table-under-test')).toHaveClass('compact');
  });

  it('phoneLines marks the frame so narrow rows collapse to two lines', () => {
    const { rerender } = render(DataTableHarness, {});
    expect(screen.getByTestId('table-under-test')).not.toHaveClass('phone-lines');
    rerender({ phoneLines: true });
    expect(screen.getByTestId('table-under-test')).toHaveClass('phone-lines');
  });

  describe('groups', () => {
    const rows = [
      { id: 'a', name: 'Alpha', status: 'ok', used: 12 },
      { id: 'b', name: 'Beta', status: 'ok', used: 3 },
      { id: 'c', name: 'Gamma', status: 'paused', used: 1 },
    ];

    it('puts a quiet header row before each run of rows with the same group key', () => {
      render(DataTableHarness, { rows, withGroups: true });
      expect(screen.getByTestId('group-ok')).toHaveTextContent('ok · 2');
      expect(screen.getByTestId('group-paused')).toHaveTextContent('paused · 1');
      const body = within(screen.getByTestId('table-under-test')).getAllByRole('row');
      // head + group + 2 rows + group + 1 row
      expect(body).toHaveLength(6);
      expect(body[1]).toHaveAttribute('data-group-row');
      expect(body[1]!.querySelector('td')).toHaveAttribute('colspan', '3');
    });

    it('a group header is not a link, a tab stop or a row of its own data', async () => {
      const user = userEvent.setup();
      const onRowClick = vi.fn();
      render(DataTableHarness, { rows, withGroups: true, onRowClick });
      const header = screen.getByTestId('group-ok').closest('tr')!;
      expect(header).not.toHaveAttribute('tabindex');
      await user.click(screen.getByTestId('group-ok'));
      expect(onRowClick).not.toHaveBeenCalled();
    });

    it('draws no group rows without groupBy', () => {
      render(DataTableHarness, { rows });
      expect(screen.queryByTestId('group-ok')).toBeNull();
    });
  });

  describe('rowHref', () => {
    it('puts a real link in the primary cell and makes the row a single tab stop', () => {
      render(DataTableHarness, { withHref: true });
      const row = screen.getByTestId('row-a');
      const link = within(row).getByRole('link', { name: 'Alpha' });
      expect(link).toHaveAttribute('href', '/keys/a');
      expect(link).toHaveAttribute('tabindex', '-1');
      expect(row).toHaveAttribute('tabindex', '0');
      expect(row.getAttribute('class')).toContain('cursor-pointer');
    });

    it('a click anywhere on the row follows the link', async () => {
      const user = userEvent.setup();
      render(DataTableHarness, { withHref: true });
      const clicked = vi.fn((event: Event) => event.preventDefault());
      screen.getByRole('link', { name: 'Alpha' }).addEventListener('click', clicked);
      await user.click(screen.getByTestId('cell-used-a'));
      expect(clicked).toHaveBeenCalledTimes(1);
    });

    it('Enter and Space on the focused row follow the link', async () => {
      const user = userEvent.setup();
      render(DataTableHarness, { withHref: true });
      const clicked = vi.fn((event: Event) => event.preventDefault());
      screen.getByRole('link', { name: 'Beta' }).addEventListener('click', clicked);
      screen.getByTestId('row-b').focus();
      await user.keyboard('{Enter}');
      await user.keyboard(' ');
      expect(clicked).toHaveBeenCalledTimes(2);
    });

    it('a control inside the row keeps its own click (the row link stays quiet)', async () => {
      const user = userEvent.setup();
      const onmenu = vi.fn();
      render(DataTableHarness, { withHref: true, withMenu: true, onmenu });
      const clicked = vi.fn((event: Event) => event.preventDefault());
      screen.getByRole('link', { name: 'Alpha' }).addEventListener('click', clicked);
      await user.click(
        within(screen.getByTestId('row-a')).getByRole('button', { name: 'More actions' }),
      );
      await user.click(screen.getByRole('button', { name: 'Edit Alpha' }));
      expect(onmenu).toHaveBeenCalledWith('a');
      expect(clicked).not.toHaveBeenCalled();
    });

    it('a row without rowHref is not focusable and has no link', () => {
      render(DataTableHarness);
      const row = screen.getByTestId('row-a');
      expect(row).not.toHaveAttribute('tabindex');
      expect(within(row).queryByRole('link')).toBeNull();
    });
  });

  describe('onRowClick', () => {
    it('a click anywhere on the row reports that row and makes the row one tab stop', async () => {
      const user = userEvent.setup();
      const onRowClick = vi.fn();
      render(DataTableHarness, { onRowClick });
      const row = screen.getByTestId('row-a');
      expect(row).toHaveAttribute('tabindex', '0');
      expect(row.getAttribute('class')).toContain('cursor-pointer');
      expect(within(row).queryByRole('link')).toBeNull();
      await user.click(screen.getByTestId('cell-used-a'));
      expect(onRowClick).toHaveBeenCalledTimes(1);
      expect(onRowClick).toHaveBeenCalledWith(expect.objectContaining({ id: 'a', name: 'Alpha' }));
    });

    it('Enter and Space on the focused row report it', async () => {
      const user = userEvent.setup();
      const onRowClick = vi.fn();
      render(DataTableHarness, { onRowClick });
      screen.getByTestId('row-b').focus();
      await user.keyboard('{Enter}');
      await user.keyboard(' ');
      expect(onRowClick).toHaveBeenCalledTimes(2);
      expect(onRowClick).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'b' }));
    });

    it('a control inside the row (the ⋯ menu) does not trigger the row click', async () => {
      const user = userEvent.setup();
      const onRowClick = vi.fn();
      const onmenu = vi.fn();
      render(DataTableHarness, { onRowClick, withMenu: true, onmenu });
      await user.click(
        within(screen.getByTestId('row-a')).getByRole('button', { name: 'More actions' }),
      );
      await user.click(screen.getByRole('button', { name: 'Edit Alpha' }));
      expect(onmenu).toHaveBeenCalledWith('a');
      expect(onRowClick).not.toHaveBeenCalled();
    });

    it('rowHref wins when both are given (a link row never double-fires)', async () => {
      const user = userEvent.setup();
      const onRowClick = vi.fn();
      render(DataTableHarness, { onRowClick, withHref: true });
      screen
        .getByRole('link', { name: 'Alpha' })
        .addEventListener('click', (e) => e.preventDefault());
      await user.click(screen.getByTestId('cell-used-a'));
      expect(onRowClick).not.toHaveBeenCalled();
    });
  });

  describe('rowMenu', () => {
    it('adds the shared ⋯ menu as the last cell of every row, items from the snippet', async () => {
      const user = userEvent.setup();
      render(DataTableHarness, { withMenu: true });
      const cells = within(screen.getByTestId('row-a')).getAllByRole('cell');
      const last = cells[cells.length - 1] as HTMLElement;
      const trigger = within(last).getByRole('button', { name: 'More actions' });
      expect(trigger).toHaveClass('menu-trigger');
      expect(last).not.toHaveAttribute('data-label');
      await user.click(trigger);
      expect(screen.getByRole('button', { name: 'Edit Alpha' })).toBeInTheDocument();
    });

    it('draws no ⋯ on a row that has nothing to offer (rowHasMenu), but keeps the cell', () => {
      render(DataTableHarness, { withMenu: true, menuOnlyFor: 'a' });
      expect(
        within(screen.getByTestId('row-a')).getByRole('button', { name: 'More actions' }),
      ).toBeInTheDocument();
      expect(within(screen.getByTestId('row-b')).queryByRole('button')).toBeNull();
      expect(within(screen.getByTestId('row-b')).getAllByRole('cell')).toHaveLength(4);
    });

    it('puts test ids on the ⋯ trigger and on the panel that holds the items', async () => {
      const user = userEvent.setup();
      render(DataTableHarness, { withMenu: true });
      const trigger = within(screen.getByTestId('row-a')).getByTestId('menu-trigger');
      await user.click(trigger);
      const panel = screen.getByTestId('menu-panel');
      expect(within(panel).getByRole('button', { name: 'Edit Alpha' })).toBeInTheDocument();
    });

    it('has no menu column without the snippet', () => {
      render(DataTableHarness);
      expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
    });
  });

  describe('infinite scroll', () => {
    it('asks for more through the shared sentinel when it nears the viewport', () => {
      const onMore = vi.fn();
      render(DataTableHarness, { onMore });
      expect(screen.getByTestId('infinite-sentinel')).toBeInTheDocument();
      observers[0]?.([{ isIntersecting: true }]);
      expect(onMore).toHaveBeenCalledTimes(1);
    });

    it('has no sentinel when there is nothing more to load', () => {
      render(DataTableHarness);
      expect(screen.queryByTestId('infinite-sentinel')).toBeNull();
    });
  });

  it('shows the empty snippet instead of an empty table', () => {
    render(DataTableHarness, { rows: [] });
    expect(screen.getByTestId('empty')).toHaveTextContent('No keys yet.');
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('marks the frame busy while loading', () => {
    render(DataTableHarness, { loading: true });
    expect(screen.getByTestId('table-under-test')).toHaveAttribute('aria-busy', 'true');
  });

  it('marks a highlighted or muted row with data-tone, and leaves other rows unmarked', () => {
    const { unmount } = render(DataTableHarness);
    expect(screen.getByTestId('row-a')).not.toHaveAttribute('data-tone');
    unmount();
    render(DataTableHarness, { withTone: true });
    expect(screen.getByTestId('row-a')).toHaveAttribute('data-tone', 'selected');
    expect(screen.getByTestId('row-b')).toHaveAttribute('data-tone', 'muted');
  });
});
