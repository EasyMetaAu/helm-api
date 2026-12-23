import type { Page } from "@playwright/test";

// DOM layout budget for the v2 redesign (the runtime half of scripts/ui-layout-guard.test.ts).
// The @helm/ui primitives emit `data-ui="..."`, so a page's layout can be checked with a few
// measurements instead of screenshots:
//
//   1. no two `[data-ui=section]` share a row (no page-level columns);
//   2. box budget: at most N bordered boxes start in the first 900px (flat first);
//   3. every child of a `[data-ui=tile-grid]` has the same width (equal tiles);
//   4. no horizontal overflow;
//   5. no rendered text under 12px;
//   6. a section heading, or a KPI stat strip, is visible in the first 600px (the page answers
//      something at once).
//
// The decision functions are pure (rects in, verdict out) and unit-tested in
// layout-budget.test.ts; `collectLayout` reads the rects from the browser and `checkLayout`
// returns one readable line per violation.

export interface Rect {
  id: string;
  top: number;
  bottom: number;
  left: number;
  right: number;
  /** Set for sections inside one `[data-ui=section-row]`: they may share a row on purpose. */
  group?: string;
}

export interface Box {
  id: string;
  top: number;
  width: number;
  height: number;
}

const ROUNDING = 1;

const contains = (outer: Rect, inner: Rect): boolean =>
  outer.left <= inner.left + ROUNDING &&
  outer.right >= inner.right - ROUNDING &&
  outer.top <= inner.top + ROUNDING &&
  outer.bottom >= inner.bottom - ROUNDING;

/** Pairs of sections whose vertical ranges overlap: they sit side by side. */
export function sharedRowPairs(sections: readonly Rect[]): Array<[string, string]> {
  const pairs: Array<[string, string]> = [];
  for (let i = 0; i < sections.length; i++) {
    for (let j = i + 1; j < sections.length; j++) {
      const a = sections[i] as Rect;
      const b = sections[j] as Rect;
      if (contains(a, b) || contains(b, a)) continue; // nesting is not a shared row
      if (a.group !== undefined && a.group === b.group) continue; // a deliberate SectionRow
      const overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (overlap > ROUNDING) pairs.push([a.id, b.id]);
    }
  }
  return pairs;
}

/** How many boxes start above the fold line. */
export function boxesInFold(boxes: readonly Box[], fold: number): number {
  return boxes.filter((box) => box.top < fold).length;
}

/** True when the tiles are not all the same width (within 1px). */
export function unequalTiles(widths: readonly number[]): boolean {
  if (widths.length < 2) return false;
  return Math.max(...widths) - Math.min(...widths) > ROUNDING;
}

/** True when at least one section heading starts inside the first `limit` px. */
export function headingInFold(tops: readonly number[], limit: number): boolean {
  return tops.some((top) => top >= 0 && top < limit);
}

/** The narrowest a v3 card may be: 22rem. Below it a card reads as a squeezed column. */
export const MIN_CARD_WIDTH = 352;

/**
 * Cards squeezed below 22rem by sharing a row, named with their width. A card that fills its
 * whole row (the one-column phone layout) is as wide as the screen allows and is never squeezed.
 */
export function narrowCards(
  cards: ReadonlyArray<{ id: string; width: number; fillsRow?: boolean }>,
): string[] {
  return cards
    .filter((card) => !card.fillsRow && card.width < MIN_CARD_WIDTH - ROUNDING)
    .map((card) => `${card.id} (${Math.round(card.width)}px)`);
}

export interface LayoutSnapshot {
  sections: Rect[];
  boxes: Box[];
  /** The v3 cards on the page (`[data-ui=card]`) with their width. */
  cards: Array<{ id: string; width: number; fillsRow: boolean }>;
  /** True when the page lays its cards on a `[data-ui=card-grid]`: cards may share rows. */
  cardGrid: boolean;
  tileGrids: number[][];
  overflowing: string[];
  smallText: string[];
  headingTops: number[];
  /**
   * Tops of the visible KPI stat strips (`[data-ui=stat-strip]`). A strip of numbers answers the
   * page at once, so one inside the heading limit counts like a section heading.
   */
  statStripTops?: number[];
}

/** Reads the measurements from the page. Self-contained: it is serialised into the browser. */
export async function collectLayout(page: Page): Promise<LayoutSnapshot> {
  return page.evaluate(() => {
    const visible = (el: Element): boolean => {
      const style = getComputedStyle(el);
      return (
        style.display !== "none" && style.visibility !== "hidden" && el.getClientRects().length > 0
      );
    };
    const name = (el: Element, index: number): string =>
      el.getAttribute("data-testid") || el.id || `${el.tagName.toLowerCase()}#${index}`;

    const rows = [...document.querySelectorAll("[data-ui=section-row]")];
    const sections = [...document.querySelectorAll("[data-ui=section]")]
      .filter(visible)
      .map((el, index) => {
        const box = el.getBoundingClientRect();
        const heading = el.querySelector("h2, h3");
        const row = el.parentElement?.closest("[data-ui=section-row]");
        return {
          id: heading?.textContent?.trim() || name(el, index),
          top: box.top + scrollY,
          bottom: box.bottom + scrollY,
          left: box.left,
          right: box.right,
          ...(row ? { group: `row-${rows.indexOf(row)}` } : {}),
        };
      });

    // A "box" is a bordered, rounded surface of real size. Controls (buttons, inputs, chips,
    // menu triggers) are bordered too but are not surfaces, so they are left out by tag,
    // role and size.
    const CONTROLS = new Set([
      "BUTTON",
      "A",
      "INPUT",
      "SELECT",
      "TEXTAREA",
      "SVG",
      "IMG",
      "SUMMARY",
      "TD",
      "TH",
      "TR",
      "TABLE",
    ]);
    const boxes = [...document.body.querySelectorAll("*")]
      .filter((el) => {
        if (CONTROLS.has(el.tagName.toUpperCase())) return false;
        if (["tab", "switch", "combobox", "option"].includes(el.getAttribute("role") ?? "")) {
          return false;
        }
        if (!visible(el)) return false;
        const style = getComputedStyle(el);
        const bordered = ["Top", "Right", "Bottom", "Left"].some(
          (side) => parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0,
        );
        const rounded = parseFloat(style.borderTopLeftRadius) > 0;
        const rect = el.getBoundingClientRect();
        return bordered && rounded && rect.width >= 160 && rect.height >= 48;
      })
      .map((el, index) => {
        const rect = el.getBoundingClientRect();
        return {
          id: name(el, index),
          top: rect.top + scrollY,
          width: rect.width,
          height: rect.height,
        };
      });

    const tileGrids = [...document.querySelectorAll("[data-ui=tile-grid]")]
      .filter(visible)
      .map((grid) => [...grid.children].map((child) => child.getBoundingClientRect().width));

    const scrollers = [document.documentElement, document.querySelector("main")].filter(
      (el): el is HTMLElement => el !== null,
    );
    const overflowing = scrollers
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => `${el.tagName.toLowerCase()} ${el.scrollWidth}>${el.clientWidth}`);

    const smallText: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || !node.textContent?.trim()) continue;
      if (["SCRIPT", "STYLE", "NOSCRIPT"].includes(parent.tagName)) continue;
      if (!visible(parent) || parent.closest(".sr-only")) continue;
      const size = parseFloat(getComputedStyle(parent).fontSize);
      if (size < 12) smallText.push(`${size}px "${node.textContent.trim().slice(0, 30)}"`);
    }

    // The request hero states the verdict in one line (not a heading): it is what answers the
    // page at once, so it counts like a section heading.
    const headingTops = [
      ...document.querySelectorAll(
        "[data-ui=section] :is(h2, h3), [data-ui=card] :is(h2, h3), [data-ui=hero]",
      ),
    ]
      .filter(visible)
      .map((el) => el.getBoundingClientRect().top);

    const statStripTops = [...document.querySelectorAll("[data-ui=stat-strip]")]
      .filter(visible)
      .map((el) => el.getBoundingClientRect().top);

    const cards = [...document.querySelectorAll("[data-ui=card]")]
      .filter(visible)
      .map((el, index) => {
        const width = el.getBoundingClientRect().width;
        const grid = el.closest("[data-ui=card-grid]");
        return {
          id: el.querySelector("h2, h3")?.textContent?.trim() || name(el, index),
          width,
          // Fills its row: as wide as the grid itself (one column on a phone).
          fillsRow: grid !== null && width >= grid.getBoundingClientRect().width - 1,
        };
      });
    const cardGrid = document.querySelector("[data-ui=card-grid]") !== null;

    return {
      sections,
      boxes,
      cards,
      cardGrid,
      tileGrids,
      overflowing,
      smallText: smallText.slice(0, 10),
      headingTops,
      statStripTops,
    };
  });
}

export interface BudgetOptions {
  /** First-screen height; the box budget counts boxes that start above it. */
  fold?: number;
  /** Most bordered boxes allowed in the first screen (4; 5 on request detail). */
  boxBudget?: number;
  /** A section heading must start above this line. */
  headingLimit?: number;
}

/** One readable line per violated rule; empty means the page is within budget. */
export function evaluateLayout(snapshot: LayoutSnapshot, options: BudgetOptions = {}): string[] {
  const { fold = 900, boxBudget = 4, headingLimit = 600 } = options;
  const violations: string[] = [];

  for (const [a, b] of sharedRowPairs(snapshot.sections)) {
    violations.push(`sections share a row: ${a} | ${b}`);
  }
  // A card-grid page is made of cards, so the box budget (a flat-first rule) does not apply;
  // its own rule is that no card is squeezed below 22rem.
  if (snapshot.cardGrid) {
    for (const card of narrowCards(snapshot.cards)) {
      violations.push(`card narrower than 22rem: ${card}`);
    }
  } else {
    const boxCount = boxesInFold(snapshot.boxes, fold);
    if (boxCount > boxBudget) {
      violations.push(`${boxCount} bordered boxes in the first ${fold}px (budget ${boxBudget})`);
    }
  }
  snapshot.tileGrids.forEach((widths, index) => {
    if (unequalTiles(widths)) {
      violations.push(
        `tile-grid #${index} has unequal tiles: ${widths.map(Math.round).join(", ")}`,
      );
    }
  });
  for (const item of snapshot.overflowing) violations.push(`horizontal overflow: ${item}`);
  for (const item of snapshot.smallText) violations.push(`text under 12px: ${item}`);
  const hasHeadings = snapshot.sections.length > 0 || snapshot.cards.length > 0;
  const answered =
    headingInFold(snapshot.headingTops, headingLimit) ||
    headingInFold(snapshot.statStripTops ?? [], headingLimit);
  if (hasHeadings && !answered) {
    violations.push(`no section heading in the first ${headingLimit}px`);
  }
  return violations;
}

/** Measure the page and evaluate it against the budget. */
export async function checkLayout(page: Page, options?: BudgetOptions): Promise<string[]> {
  return evaluateLayout(await collectLayout(page), options);
}

/** Where the trend and the model share sit on an Overview, for the SectionRow assertions. */
export async function measureChartsRow(page: Page): Promise<{
  trend: { left: number; right: number; top: number; width: number; height: number };
  share: { left: number; right: number; top: number; width: number; height: number };
  chart: { width: number; height: number };
}> {
  return page.evaluate(() => {
    const rect = (testid: string) => {
      const el = document.querySelector(`[data-testid=${testid}]`) as HTMLElement;
      const r = el.getBoundingClientRect();
      return {
        left: r.left,
        right: r.right,
        top: r.top + scrollY,
        width: r.width,
        height: r.height,
      };
    };
    const chart = document.querySelector("[data-testid=token-trend]") as HTMLElement;
    return {
      trend: rect("trend-card"),
      share: rect("model-share-card"),
      chart: { width: chart.clientWidth, height: chart.clientHeight },
    };
  });
}

/**
 * The right-most x-axis label of the trend chart against the chart's own box. A label that
 * ends past `boxRight` is cut off ("6:37 /"). Waits for the axis to be drawn first.
 */
export async function measureLastTick(
  page: Page,
): Promise<{ text: string; labelRight: number; boxRight: number }> {
  await page.waitForFunction(
    () => document.querySelectorAll("[data-testid=token-trend-output] svg text").length > 0,
  );
  return page.evaluate(() => {
    const box = document.querySelector("[data-testid=token-trend-output]") as HTMLElement;
    const labels = [...box.querySelectorAll("svg text")]
      .filter((el) => el.textContent?.trim())
      .map((el) => ({
        el,
        text: el.textContent?.trim() ?? "",
        rect: el.getBoundingClientRect(),
      }));
    // the x axis is the bottom row: the labels that share the lowest line
    const bottom = Math.max(...labels.map((l) => l.rect.bottom));
    const axis = labels.filter((l) => Math.abs(l.rect.bottom - bottom) < 3);
    const last = axis.reduce((a, b) => (b.rect.right > a.rect.right ? b : a));
    let { text } = last;
    let labelRight = last.rect.right;
    // The label is the current time, so its width depends on when the test runs. Measure the
    // widest two-digit hour in its place: the result must not change with the clock.
    // Intl may put a narrow no-break space before AM/PM, so reuse the separator it drew.
    const clock = /^\d{1,2}:\d{2}(\s)[AP]M$/.exec(text);
    if (clock) {
      const leaf = last.el.querySelector("tspan") ?? last.el;
      const shown = leaf.textContent;
      for (const hour of [10, 11, 12]) {
        for (let minute = 0; minute < 60; minute++) {
          for (const half of ["AM", "PM"]) {
            const candidate = `${hour}:${String(minute).padStart(2, "0")}${clock[1]}${half}`;
            leaf.textContent = candidate;
            const { right } = last.el.getBoundingClientRect();
            if (right > labelRight) {
              labelRight = right;
              text = candidate;
            }
          }
        }
      }
      leaf.textContent = shown;
    }
    return { text, labelRight, boxRight: box.getBoundingClientRect().right };
  });
}

/** The widths every migrated page is checked at: phone, tablet, laptop, ultrawide. */
export const LAYOUT_WIDTHS = [390, 768, 1440, 3440] as const;
