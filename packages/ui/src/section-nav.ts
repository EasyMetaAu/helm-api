// Scroll-spy for `SectionNav`: which section is "current" for the reader. Pure, so the
// rule is unit-tested without a browser.
export interface SectionRect {
  id: string;
  /** Viewport-relative top of the section element. */
  top: number;
  bottom: number;
}

/**
 * The current section is the last one whose top has scrolled up to `offset` (the height of
 * the sticky bar plus a little air). Before any section has reached it, the first one is
 * current. At the very end of the scroller the last section wins, because a short last
 * section can never reach the offset.
 */
export function pickActiveSection(
  rects: readonly SectionRect[],
  offset: number,
  atEnd: boolean,
): string | null {
  const last = rects[rects.length - 1];
  if (!last) return null;
  if (atEnd && rects.length > 1) return last.id;
  let current = rects[0]?.id ?? null;
  for (const rect of rects) {
    if (rect.top <= offset) current = rect.id;
  }
  return current;
}
