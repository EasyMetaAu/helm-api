// Column description for `DataTable`. Kept out of the component so pages and tests can
// build column lists with a plain import.
export interface DataColumn {
  id: string;
  /** Header text; also the label each cell shows when the row stacks on a narrow frame. */
  header: string;
  /** `end` right-aligns numbers (table layout only). */
  align?: 'start' | 'end';
  /** `fit` shrinks the column to its content, `grow` (default) shares the rest, or a CSS width. */
  width?: 'fit' | 'grow' | (string & {});
  /**
   * Hide the column while the table FRAME (not the viewport) is narrower than this. This is
   * how a laptop drops two low-value columns and an ultrawide shows them, with no sideways
   * scroll. One of the three supported widths.
   */
  hideBelow?: '40rem' | '64rem' | '96rem';
  /** `phoneLines` only: the cell takes a whole line of its own when the row stacks. */
  wide?: boolean;
  /** The column that carries the row link and the row's name. Defaults to the first. */
  primary?: boolean;
}
