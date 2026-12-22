import { describe, expect, it } from 'vitest';
import { allEnumLabelKeys, enumLabel } from './enum-labels.js';

describe('enumLabel — raw backend enums become display labels', () => {
  it('maps known values to their label key', () => {
    expect(enumLabel('effort', 'xhigh')).toBe('Extra high');
    expect(enumLabel('effort', 'none')).toBe('None');
    expect(enumLabel('decidedBy', 'eval')).toBe('eval');
    expect(enumLabel('lane', 'passthrough')).toBe('Pinned model');
    expect(enumLabel('role', 'root')).toBe('Admin key');
    expect(enumLabel('memoryMode', 'observe')).toBe('Record only');
    expect(enumLabel('memoryMode', 'inject')).toBe('Record and use');
    expect(enumLabel('memoryMode', 'off')).toBe('Memory off');
    expect(enumLabel('taskType', 'tool_use')).toBe('Tool use');
  });

  it('labels the real classifier vocabulary, including pass-through requests', () => {
    expect(enumLabel('taskType', 'passthrough')).toBe('Pass-through');
    expect(enumLabel('complexity', 'passthrough')).toBe('Pass-through');
    expect(enumLabel('complexity', 'standard')).toBe('Standard');
    expect(enumLabel('complexity', 'reasoning')).toBe('Needs reasoning');
  });

  it('keeps unknown values verbatim so a new backend enum member never blanks', () => {
    expect(enumLabel('effort', 'ultra')).toBe('ultra');
    expect(enumLabel('lane', 'balanced')).toBe('balanced');
  });

  it('does not treat Object prototype keys as labels', () => {
    expect(enumLabel('effort', 'constructor')).toBe('constructor');
  });

  it('renders empty values as an em dash', () => {
    expect(enumLabel('effort', null)).toBe('—');
    expect(enumLabel('effort', undefined)).toBe('—');
    expect(enumLabel('effort', '')).toBe('—');
  });

  it('exposes a de-duplicated key list', () => {
    const keys = allEnumLabelKeys();
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toContain('Extra high');
  });
});
