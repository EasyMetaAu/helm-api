import { describe, expect, it } from 'vitest';
import { friendlyUpstreamError } from './friendly-error';

describe('friendlyUpstreamError', () => {
  it.each([
    [
      'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing.',
      'The provider account is out of credit. Top it up to continue.',
    ],
    [
      'insufficient_quota: You exceeded your current quota',
      'The provider account is out of credit. Top it up to continue.',
    ],
    ['429 Too Many Requests', 'The provider is limiting requests for now. It recovers by itself.'],
    [
      'rate_limit_error: This request would exceed the rate limit',
      'The provider is limiting requests for now. It recovers by itself.',
    ],
    [
      '401 invalid x-api-key',
      'The provider rejected this key or login. Replace the key or sign in again.',
    ],
    [
      'OAuth token has expired',
      'The provider rejected this key or login. Replace the key or sign in again.',
    ],
    ['fetch failed: ECONNRESET', 'Helm could not reach the provider. It will try again.'],
    ['upstream timeout after 30s', 'Helm could not reach the provider. It will try again.'],
  ])('maps %j to plain words', (raw, text) => {
    expect(friendlyUpstreamError(raw)).toBe(text);
  });

  it('returns null for text it does not recognise so the raw message stays visible', () => {
    expect(friendlyUpstreamError('something odd happened')).toBeNull();
    expect(friendlyUpstreamError('')).toBeNull();
    expect(friendlyUpstreamError(undefined)).toBeNull();
  });
});
