import { describe, expect, it } from 'vitest';
import { routeNote, routeSentence, type RouteSentenceInput } from './route-sentence.js';

// A translator that fills {params}, like the apps' `$t`.
const t = (key: string, params: Record<string, string | number> = {}): string =>
  key.replace(/\{(\w+)\}/g, (_, name: string) => String(params[name]));

const base = (over: Partial<RouteSentenceInput> = {}): RouteSentenceInput => ({
  lane: 'premium',
  classifier_output: { decided_by: null },
  ...over,
});

describe('routeSentence', () => {
  it('names the matched policy and the lane it chose', () => {
    expect(routeSentence(base({ matched_policy: 'coding_premium' }), t)).toBe(
      'Policy coding_premium selected lane premium.',
    );
  });

  it('says which source decided the lane when no policy matched', () => {
    expect(routeSentence(base({ classifier_output: { decided_by: 'rules' } }), t)).toBe(
      'Routing rules selected lane premium.',
    );
    expect(routeSentence(base({ classifier_output: { decided_by: 'eval' } }), t)).toBe(
      'The classifier model selected lane premium.',
    );
    expect(routeSentence(base({ classifier_output: { decided_by: 'fallback' } }), t)).toBe(
      'Classification used the fallback lane: premium.',
    );
  });

  it('puts a pinned continuation and an explicit model before everything else', () => {
    expect(
      routeSentence(base({ matched_policy: 'p', policy_reason: 'explicit model passthrough' }), t),
    ).toBe('The client chose an exact model; Helm passed the request to it.');
  });

  it('is empty when the record names no lane at all', () => {
    expect(routeSentence(base({ lane: '' }), t)).toBe('');
  });
});

describe('routeNote', () => {
  it('is the same sentence without its closing full stop', () => {
    expect(routeNote(base({ matched_policy: 'coding_premium' }), t)).toBe(
      'Policy coding_premium selected lane premium',
    );
  });
});
