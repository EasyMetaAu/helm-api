import { describe, expect, it } from 'vitest';
import {
  CLASSIFIER_SECTIONS,
  classifierSection,
  classifierSectionSearch,
} from './classifier-sections';

describe('classifier sections', () => {
  it('lists the rules layer first and the small-model review second', () => {
    expect(CLASSIFIER_SECTIONS).toEqual(['rules', 'review']);
  });

  it('reads ?section= and falls back to the first section for anything unknown', () => {
    expect(classifierSection('?section=review')).toBe('review');
    expect(classifierSection('?section=rules')).toBe('rules');
    expect(classifierSection('?section=bogus')).toBe('rules');
    expect(classifierSection('')).toBe('rules');
  });

  it('maps the legacy ?tab= link to the same section', () => {
    expect(classifierSection('?tab=review')).toBe('review');
    expect(classifierSection('?tab=rules')).toBe('rules');
    expect(classifierSection('?tab=bogus')).toBe('rules');
  });

  it('lets ?section= win over a leftover ?tab=', () => {
    expect(classifierSection('?tab=review&section=rules')).toBe('rules');
  });

  it('writes ?section= and drops the legacy ?tab=, keeping other params', () => {
    expect(classifierSectionSearch('', 'review')).toBe('?section=review');
    expect(classifierSectionSearch('?tab=rules', 'review')).toBe('?section=review');
    expect(classifierSectionSearch('?tab=review&x=1', 'rules')).toBe('?x=1&section=rules');
  });
});
