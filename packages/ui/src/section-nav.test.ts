import { describe, expect, it } from 'vitest';
import { pickActiveSection } from './section-nav.js';

const rect = (id: string, top: number, bottom: number) => ({ id, top, bottom });

describe('pickActiveSection', () => {
  it('picks the last section whose top has passed the offset', () => {
    const rects = [rect('a', -400, -50), rect('b', 20, 300), rect('c', 320, 600)];
    expect(pickActiveSection(rects, 72, false)).toBe('b');
  });

  it('picks the first section before any has reached the offset', () => {
    const rects = [rect('a', 200, 400), rect('b', 420, 700)];
    expect(pickActiveSection(rects, 72, false)).toBe('a');
  });

  it('picks the last section once the scroller is at its end', () => {
    // c is short: its top never reaches the offset, but the scroller is at its end
    const rects = [rect('a', -900, -300), rect('b', -200, 400), rect('c', 410, 898)];
    expect(pickActiveSection(rects, 72, false)).toBe('b');
    expect(pickActiveSection(rects, 72, true)).toBe('c');
  });

  it('ignores sections that are not in the page', () => {
    expect(pickActiveSection([], 72, false)).toBeNull();
  });
});
