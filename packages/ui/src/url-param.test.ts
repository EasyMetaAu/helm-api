import { describe, expect, it } from 'vitest';
import { hrefWithParam, withSearchParam } from './url-param.js';

describe('withSearchParam', () => {
  it('sets one param and keeps the others', () => {
    expect(withSearchParam('?a=1&tab=x', 'tab', 'y')).toBe('a=1&tab=y');
    expect(withSearchParam('', 'tab', 'y')).toBe('tab=y');
  });

  it('accepts a search string with or without the leading ?', () => {
    expect(withSearchParam('a=1', 'section', 'limits')).toBe('a=1&section=limits');
  });

  it('removes the param when the value is null', () => {
    expect(withSearchParam('?a=1&tab=x', 'tab', null)).toBe('a=1');
    expect(withSearchParam('?tab=x', 'tab', null)).toBe('');
  });

  it('encodes values', () => {
    expect(withSearchParam('', 'q', 'a b&c')).toBe('q=a+b%26c');
  });
});

describe('hrefWithParam', () => {
  it('joins the path and the new query, dropping a bare ?', () => {
    expect(hrefWithParam('/keys/k1', '?x=1', 'tab', 'usage')).toBe('/keys/k1?x=1&tab=usage');
    expect(hrefWithParam('/keys/k1', '?tab=usage', 'tab', null)).toBe('/keys/k1');
  });
});
