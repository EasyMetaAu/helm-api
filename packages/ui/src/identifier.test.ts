import { describe, expect, it } from 'vitest';
import { shortenIdentifier } from './identifier.js';

describe('shortenIdentifier', () => {
  it('keeps a short identifier whole', () => {
    expect(shortenIdentifier('sess_abc123', 8, 4)).toBe('sess_abc123');
  });

  it('keeps head and tail of a long hash and drops the middle', () => {
    const hash = 'a1b2c3d4e5f60718293a4b5c6d7e8f9001122334455667788';
    expect(shortenIdentifier(hash, 8, 4)).toBe('a1b2c3d4…7788');
  });

  it('does not shorten when the result would not be shorter', () => {
    expect(shortenIdentifier('abcdefghijkl', 8, 4)).toBe('abcdefghijkl');
    expect(shortenIdentifier('abcdefghijklm', 8, 4)).toBe('abcdefghijklm');
  });

  it('returns an empty string for nullish input', () => {
    expect(shortenIdentifier(null, 8, 4)).toBe('');
    expect(shortenIdentifier(undefined, 8, 4)).toBe('');
  });
});
