import { describe, expect, it } from 'vitest';
import { filterLanes, laneChips, toggleLane } from './lane-picker.js';

describe('filterLanes', () => {
  const lanes = ['premium', 'Balanced', 'economy', 'gpt-image', 'grok-imagine-video'];

  it('lists every lane alphabetically when the search is empty', () => {
    expect(filterLanes(lanes, '')).toEqual([
      'Balanced',
      'economy',
      'gpt-image',
      'grok-imagine-video',
      'premium',
    ]);
    expect(filterLanes(lanes, '   ')).toHaveLength(5);
  });

  it('matches any part of the name, ignoring case and outer spaces', () => {
    expect(filterLanes(lanes, ' IMAG ')).toEqual(['gpt-image', 'grok-imagine-video']);
    expect(filterLanes(lanes, 'zzz')).toEqual([]);
  });

  it('does not change the input', () => {
    const copy = [...lanes];
    filterLanes(lanes, 'e');
    expect(lanes).toEqual(copy);
  });
});

describe('toggleLane', () => {
  it('adds a lane at the end and removes it again', () => {
    expect(toggleLane(['economy'], 'premium', true)).toEqual(['economy', 'premium']);
    expect(toggleLane(['economy', 'premium'], 'economy', false)).toEqual(['premium']);
  });

  it('never adds the same lane twice', () => {
    expect(toggleLane(['economy'], 'economy', true)).toEqual(['economy']);
  });
});

describe('laneChips', () => {
  it('keeps the chosen order and still shows a lane that no longer exists', () => {
    expect(laneChips(['premium', 'gone', 'economy'], ['economy', 'premium'])).toEqual([
      { name: 'premium', known: true },
      { name: 'gone', known: false },
      { name: 'economy', known: true },
    ]);
  });
});
