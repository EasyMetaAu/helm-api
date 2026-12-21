import { describe, expect, it } from 'vitest';
import { countFieldChanges, countKeyedChanges, isEqual } from './changes.js';

describe('isEqual', () => {
  it('compares nested values and ignores keys whose value is undefined', () => {
    expect(isEqual({ a: 1, b: { c: [1, 2] } }, { b: { c: [1, 2] }, a: 1 })).toBe(true);
    expect(isEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(isEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(isEqual([1, 2], [2, 1])).toBe(false);
    expect(isEqual(null, undefined)).toBe(false);
    expect(isEqual(NaN, NaN)).toBe(true);
  });
});

describe('countKeyedChanges', () => {
  const key = (item: { id: string }) => item.id;
  const base = [
    { id: 'a', v: 1 },
    { id: 'b', v: 2 },
    { id: 'c', v: 3 },
  ];

  it('is 0 for an identical list', () => {
    expect(countKeyedChanges(base, structuredClone(base), key)).toBe(0);
  });

  it('counts an edited item once', () => {
    const next = structuredClone(base);
    next[1].v = 9;
    expect(countKeyedChanges(base, next, key)).toBe(1);
  });

  it('counts removed and added items', () => {
    const next = [base[0], base[2], { id: 'd', v: 4 }];
    expect(countKeyedChanges(base, next, key)).toBe(2);
  });

  it('counts a pure reorder as one change', () => {
    expect(countKeyedChanges(base, [base[1], base[0], base[2]], key)).toBe(1);
  });

  it('does not count a reorder that only came from a removal', () => {
    expect(countKeyedChanges(base, [base[0], base[2]], key)).toBe(1);
  });
});

describe('countFieldChanges', () => {
  it('counts the fields that differ from the saved copy', () => {
    const saved = { a: 1, b: 'x', c: false };
    expect(countFieldChanges(saved, { ...saved })).toBe(0);
    expect(countFieldChanges(saved, { ...saved, a: 2, c: true })).toBe(2);
  });

  it('counts a field that exists on only one side', () => {
    expect(countFieldChanges({ a: 1 }, { a: 1, b: 2 })).toBe(1);
    expect(countFieldChanges({ a: 1, b: 2 }, { a: 1 })).toBe(1);
  });
});
