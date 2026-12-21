import { describe, expect, it } from 'vitest';
import { dropIndex, keyboardTarget, moveItem } from './reorder.js';

describe('moveItem', () => {
  it('moves an item to a later position', () => {
    expect(moveItem(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
  });

  it('moves an item to an earlier position', () => {
    expect(moveItem(['a', 'b', 'c', 'd'], 3, 1)).toEqual(['a', 'd', 'b', 'c']);
  });

  it('gives the same order the old up/down buttons gave (adjacent swap)', () => {
    const list = ['jev', 'chat', 'backup'];
    for (let i = 0; i < list.length - 1; i += 1) {
      const swapped = [...list];
      [swapped[i], swapped[i + 1]] = [swapped[i + 1], swapped[i]];
      expect(moveItem(list, i, i + 1)).toEqual(swapped);
      expect(moveItem(list, i + 1, i)).toEqual(swapped);
    }
  });

  it('returns an unchanged copy for a no-op or an out-of-range move', () => {
    const list = ['a', 'b'];
    for (const [from, to] of [
      [0, 0],
      [-1, 1],
      [0, 2],
      [2, 0],
    ]) {
      const next = moveItem(list, from, to);
      expect(next).toEqual(list);
      expect(next).not.toBe(list);
    }
  });
});

describe('keyboardTarget', () => {
  it('maps ArrowUp and ArrowDown to the neighbouring index', () => {
    expect(keyboardTarget('ArrowUp', 2, 4)).toBe(1);
    expect(keyboardTarget('ArrowDown', 2, 4)).toBe(3);
  });

  it('maps Home and End to the ends', () => {
    expect(keyboardTarget('Home', 2, 4)).toBe(0);
    expect(keyboardTarget('End', 1, 4)).toBe(3);
  });

  it('stays put at the edges and ignores other keys', () => {
    expect(keyboardTarget('ArrowUp', 0, 4)).toBeNull();
    expect(keyboardTarget('ArrowDown', 3, 4)).toBeNull();
    expect(keyboardTarget('Enter', 1, 4)).toBeNull();
  });
});

describe('dropIndex', () => {
  const rows = [
    { top: 0, height: 40 },
    { top: 50, height: 40 },
    { top: 100, height: 40 },
  ];

  it('picks the row whose upper half the pointer is above', () => {
    expect(dropIndex(rows, 5)).toBe(0);
    expect(dropIndex(rows, 60)).toBe(1);
    expect(dropIndex(rows, 119)).toBe(2);
  });

  it('picks the last row below the list', () => {
    expect(dropIndex(rows, 400)).toBe(2);
  });

  it('is -1 for an empty list', () => {
    expect(dropIndex([], 10)).toBe(-1);
  });
});
