import { describe, expect, it } from 'vitest';
import { parseSection, SETTINGS_SECTIONS, sectionSearch } from './settings-sections';

describe('parseSection', () => {
  it('accepts every section id', () => {
    for (const id of SETTINGS_SECTIONS) expect(parseSection(id)).toBe(id);
  });

  it('falls back to the first section for a missing or unknown value', () => {
    expect(parseSection(null)).toBe('traffic');
    expect(parseSection('')).toBe('traffic');
    expect(parseSection('nope')).toBe('traffic');
  });
});

describe('sectionSearch', () => {
  it('sets ?section= and keeps the other parameters', () => {
    expect(sectionSearch('', 'privacy')).toBe('?section=privacy');
    expect(sectionSearch('?x=1&section=traffic', 'retention')).toBe('?x=1&section=retention');
  });
});
