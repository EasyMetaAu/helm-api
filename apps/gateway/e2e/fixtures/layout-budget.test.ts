import { describe, expect, it } from "vitest";
import {
  boxesInFold,
  headingInFold,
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
