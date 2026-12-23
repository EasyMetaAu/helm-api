import { describe, expect, it } from "vitest";
import {
  boxesInFold,
  evaluateLayout,
  headingInFold,
  type LayoutSnapshot,
  narrowCards,
  type Rect,
  sharedRowPairs,
  unequalTiles,
} from "./layout-budget.js";

const rect = (id: string, top: number, bottom: number, left = 0, right = 100): Rect => ({
  id,
  top,
  bottom,
  left,
  right,
});

describe("sharedRowPairs", () => {
  it("is empty when sections are stacked", () => {
    expect(sharedRowPairs([rect("a", 0, 100), rect("b", 140, 300), rect("c", 340, 400)])).toEqual(
      [],
    );
  });

  it("reports two sections side by side (their vertical ranges overlap)", () => {
    const pairs = sharedRowPairs([
      rect("a", 0, 300, 0, 500),
      rect("b", 10, 280, 520, 1000),
      rect("c", 340, 400),
    ]);
    expect(pairs).toEqual([["a", "b"]]);
  });

  it("tolerates a 1px rounding overlap", () => {
    expect(sharedRowPairs([rect("a", 0, 100.5), rect("b", 100, 200)])).toEqual([]);
  });

  it("allows sections that sit in the same SectionRow (one deliberate wide-screen row)", () => {
    const inRow = (id: string, left: number, right: number, group = "row-0"): Rect => ({
      ...rect(id, 0, 300, left, right),
      group,
    });
    expect(sharedRowPairs([inRow("a", 0, 600), inRow("b", 640, 1000)])).toEqual([]);
  });

  it("still reports sections side by side when they are not in the same SectionRow", () => {
    const grouped = (id: string, left: number, right: number, group?: string): Rect => ({
      ...rect(id, 0, 300, left, right),
      ...(group ? { group } : {}),
    });
    expect(sharedRowPairs([grouped("a", 0, 600, "row-0"), grouped("b", 640, 1000)])).toEqual([
      ["a", "b"],
    ]);
    expect(
      sharedRowPairs([grouped("a", 0, 600, "row-0"), grouped("b", 640, 1000, "row-1")]),
    ).toEqual([["a", "b"]]);
  });

  it("ignores a section nested inside another", () => {
    expect(
      sharedRowPairs([rect("outer", 0, 400, 0, 1000), rect("inner", 50, 200, 0, 500)]),
    ).toEqual([]);
  });
});

describe("boxesInFold", () => {
  const box = (id: string, top: number) => ({ id, top, width: 400, height: 120 });

  it("counts only boxes that start inside the fold", () => {
    expect(boxesInFold([box("a", 10), box("b", 899), box("c", 900), box("d", 1200)], 900)).toBe(2);
  });

  it("is zero for a flat page", () => {
    expect(boxesInFold([], 900)).toBe(0);
  });
});

describe("unequalTiles", () => {
  it("accepts equal widths within 1px", () => {
    expect(unequalTiles([300, 300.4, 299.6])).toBe(false);
  });

  it("flags a tile that is wider than its neighbours", () => {
    expect(unequalTiles([300, 300, 420])).toBe(true);
  });

  it("accepts zero or one tile", () => {
    expect(unequalTiles([])).toBe(false);
    expect(unequalTiles([500])).toBe(false);
  });
});

describe("narrowCards", () => {
  it("accepts cards at least 22rem (352px) wide, with 1px of rounding", () => {
    expect(
      narrowCards([
        { id: "a", width: 352 },
        { id: "b", width: 351.5 },
        { id: "c", width: 900 },
      ]),
    ).toEqual([]);
  });

  it("names a card squeezed below 22rem", () => {
    expect(
      narrowCards([
        { id: "trend", width: 700 },
        { id: "share", width: 280 },
      ]),
    ).toEqual(["share (280px)"]);
  });

  it("lets a card that fills its whole row be as narrow as the phone makes it", () => {
    expect(
      narrowCards([
        { id: "one column", width: 326, fillsRow: true },
        { id: "squeezed", width: 326, fillsRow: false },
      ]),
    ).toEqual(["squeezed (326px)"]);
  });
});

describe("evaluateLayout on a card-grid page", () => {
  const base: LayoutSnapshot = {
    sections: [],
    boxes: Array.from({ length: 9 }, (_, i) => ({
      id: `card-${i}`,
      top: 10,
      width: 400,
      height: 120,
    })),
    cards: [{ id: "a", width: 600 }],
    cardGrid: true,
    tileGrids: [],
    overflowing: [],
    smallText: [],
    headingTops: [120],
  };

  it("lets cards be the boxes: the first-screen box budget does not apply", () => {
    expect(evaluateLayout(base)).toEqual([]);
    expect(evaluateLayout({ ...base, cardGrid: false })).toEqual([
      "9 bordered boxes in the first 900px (budget 4)",
    ]);
  });

  it("still flags a card that is too narrow and a missing heading", () => {
    const squeezed = evaluateLayout({
      ...base,
      cards: [{ id: "share", width: 300 }],
      headingTops: [],
    });
    expect(squeezed).toContain("card narrower than 22rem: share (300px)");
    expect(squeezed).toContain("no section heading in the first 600px");
  });
});

describe("evaluateLayout with a KPI stat strip", () => {
  const noHeading: LayoutSnapshot = {
    sections: [{ id: "later", top: 700, bottom: 900, left: 0, right: 800 }],
    boxes: [],
    cards: [],
    cardGrid: false,
    tileGrids: [],
    overflowing: [],
    smallText: [],
    headingTops: [720],
  };

  it("counts a stat strip inside the limit as first-fold content", () => {
    expect(evaluateLayout({ ...noHeading, statStripTops: [180] })).toEqual([]);
  });

  it("still fails when the strip starts below the limit", () => {
    expect(evaluateLayout({ ...noHeading, statStripTops: [640] })).toEqual([
      "no section heading in the first 600px",
    ]);
  });

  it("still fails with no strip and no heading, and ignores a strip above the page start", () => {
    expect(evaluateLayout(noHeading)).toEqual(["no section heading in the first 600px"]);
    expect(evaluateLayout({ ...noHeading, statStripTops: [-30] })).toEqual([
      "no section heading in the first 600px",
    ]);
  });

  it("keeps the limit when a custom one is passed", () => {
    expect(evaluateLayout({ ...noHeading, statStripTops: [180] }, { headingLimit: 100 })).toEqual([
      "no section heading in the first 100px",
    ]);
  });
});

describe("headingInFold", () => {
  it("passes when a section heading is in the first 600px", () => {
    expect(headingInFold([720, 480], 600)).toBe(true);
  });

  it("fails when every heading is lower, or there is none", () => {
    expect(headingInFold([640, 900], 600)).toBe(false);
    expect(headingInFold([], 600)).toBe(false);
  });

  it("ignores a heading scrolled above the page start", () => {
    expect(headingInFold([-40], 600)).toBe(false);
  });
});
