import { describe, expect, it } from 'vitest';
import { laneWirePath, relativeBox, wirePath } from './wires.js';

describe('wirePath', () => {
  it('is a horizontal-tangent S-curve through the midpoint', () => {
    expect(wirePath({ x: 0, y: 10 }, { x: 100, y: 50 })).toBe('M0 10 C50 10 50 50 100 50');
  });

  it('keeps a flat wire flat', () => {
    expect(wirePath({ x: 10, y: 20 }, { x: 110, y: 20 })).toBe('M10 20 C60 20 60 20 110 20');
  });

  it('rounds to one decimal and drops noise', () => {
    expect(wirePath({ x: 0.04, y: 10.333 }, { x: 99.96, y: 50 })).toBe('M0 10.3 C50 10.3 50 50 100 50');
  });
});

describe('laneWirePath', () => {
  it('runs down the lane and turns into the row with a rounded corner', () => {
    expect(laneWirePath({ laneX: 11, fromY: 40, rowX: 40, rowY: 100, radius: 10 })).toBe(
      'M11 40 L11 90 Q11 100 21 100 L40 100',
    );
  });

  it('a row right under the start gets a smaller corner, never a loop', () => {
    expect(laneWirePath({ laneX: 11, fromY: 40, rowX: 40, rowY: 44, radius: 10 })).toBe(
      'M11 40 L11 40 Q11 44 15 44 L40 44',
    );
  });

  it('can run back out of the row and down the lane to the next node', () => {
    expect(
      laneWirePath({ laneX: 11, fromY: 100, rowX: 40, rowY: 60, radius: 10, direction: 'out', toY: 200 }),
    ).toBe('M40 60 L21 60 Q11 60 11 70 L11 200');
  });
});

describe('relativeBox', () => {
  const origin = { left: 100, top: 200, width: 1000, height: 400 } as DOMRect;

  it('measures a box against the stage origin', () => {
    const box = relativeBox({ left: 110, top: 230, right: 210, bottom: 270, width: 100, height: 40 } as DOMRect, origin);
    expect(box).toEqual({ left: 10, top: 30, right: 110, bottom: 70, cx: 60, cy: 50 });
  });
});
