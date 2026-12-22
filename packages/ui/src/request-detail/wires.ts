// Wire geometry for the routing stage: thin S-curves between real DOM boxes. The wires are
// drawn in an absolutely positioned <svg> whose viewBox is the stage's own pixel size (never
// stretched, so the hairlines never bend), measured from the nodes and redrawn when the
// stage resizes. Everything here is pure: boxes in, path strings out.

export interface Point {
  x: number;
  y: number;
}

/** A box measured against the stage's own top-left corner. */
export interface StageBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  /** Centre. */
  cx: number;
  cy: number;
}

const round = (n: number): number => Math.round(n * 10) / 10 + 0; // + 0 turns -0 into 0

/** A horizontal-tangent S-curve: `M x0 y0 C mx y0 mx y1 x1 y1`, `mx` the midpoint. */
export function wirePath(from: Point, to: Point): string {
  const mx = (from.x + to.x) / 2;
  return `M${round(from.x)} ${round(from.y)} C${round(mx)} ${round(from.y)} ${round(mx)} ${round(to.y)} ${round(to.x)} ${round(to.y)}`;
}

/**
 * The phone shape: a wire runs straight down a lane and turns into a row with a rounded
 * corner. `in` (default) goes from the lane at `fromY` down to the row and into its left
 * edge; `out` leaves the row's left edge, turns into the lane and runs down to `toY`.
 * The corner radius shrinks when there is not enough room, so a wire never loops.
 */
export function laneWirePath(options: {
  laneX: number;
  fromY: number;
  rowX: number;
  rowY: number;
  radius: number;
  direction?: 'in' | 'out';
  toY?: number;
}): string {
  const { laneX, fromY, rowX, rowY, radius, direction = 'in', toY = rowY } = options;
  if (direction === 'out') {
    const r = Math.max(0, Math.min(radius, toY - rowY, rowX - laneX));
    return `M${round(rowX)} ${round(rowY)} L${round(laneX + r)} ${round(rowY)} Q${round(laneX)} ${round(rowY)} ${round(laneX)} ${round(rowY + r)} L${round(laneX)} ${round(toY)}`;
  }
  const r = Math.max(0, Math.min(radius, rowY - fromY, rowX - laneX));
  return `M${round(laneX)} ${round(fromY)} L${round(laneX)} ${round(rowY - r)} Q${round(laneX)} ${round(rowY)} ${round(laneX + r)} ${round(rowY)} L${round(rowX)} ${round(rowY)}`;
}

/** Measures `rect` against the stage's own rect, so the numbers are drawing coordinates. */
export function relativeBox(
  rect: Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>,
  origin: Pick<DOMRect, 'left' | 'top'>,
): StageBox {
  const left = rect.left - origin.left;
  const top = rect.top - origin.top;
  const right = rect.right - origin.left;
  const bottom = rect.bottom - origin.top;
  return { left, top, right, bottom, cx: (left + right) / 2, cy: (top + bottom) / 2 };
}
