import { describe, expect, it } from 'vitest';
import { policyReasonKey } from './policy-reason.js';

describe('policy reason in plain words', () => {
  it('maps every reason the router records to a sentence a key holder can read', () => {
    expect(policyReasonKey('explicit lane passthrough')).toEqual({
      key: 'The client chose this lane directly.',
    });
    expect(policyReasonKey('explicit model passthrough')?.key).toBe(
      'The client chose an exact model; Helm passed the request to it.',
    );
    expect(policyReasonKey('stateful Responses continuation')?.key).toBe(
      'This conversation must continue with the provider holding its state.',
    );
    expect(policyReasonKey('stateful continuation rejected')?.key).toBe(
      'This conversation could not be continued.',
    );
    expect(policyReasonKey('blocked model rejected')?.key).toBe(
      'This model is blocked for this key.',
    );
    expect(policyReasonKey('explicit passthrough rejected')?.key).toBe(
      'The chosen model is not allowed for this key.',
    );
    expect(policyReasonKey('image generation (model-pinned)')?.key).toBe(
      'Image generation uses the model the client chose.',
    );
  });

  it('explains a model alias with its lane, even when the lane was capped', () => {
    expect(policyReasonKey('model alias "fast" -> lane "economy"')).toEqual({
      key: 'The model name "{model}" points to lane {lane}.',
      params: { model: 'fast', lane: 'economy' },
    });
    expect(
      policyReasonKey('model alias "fast" -> lane "premium" (capped to "balanced")')?.params,
    ).toEqual({ model: 'fast', lane: 'premium' });
  });

  it('returns null for a reason it does not know, so the caller can fall back', () => {
    expect(policyReasonKey('something new')).toBeNull();
    expect(policyReasonKey(null)).toBeNull();
  });
});
