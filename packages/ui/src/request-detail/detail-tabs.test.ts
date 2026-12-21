import { describe, expect, it } from 'vitest';
import { resolveDetailTab, tabSearch, visibleTabs } from './detail-tabs.js';

const all = ['conversation', 'request', 'upstream', 'response', 'images'] as const;

describe('resolveDetailTab', () => {
  it('honours a valid ?tab= that is available', () => {
    expect(resolveDetailTab('response', { available: [...all] })).toBe('response');
    expect(resolveDetailTab('images', { available: [...all] })).toBe('images');
  });

  it('defaults to the conversation, else the raw request, else the first available tab', () => {
    expect(resolveDetailTab(null, { available: [...all] })).toBe('conversation');
    expect(resolveDetailTab(null, { available: ['request', 'response'] })).toBe('request');
    expect(resolveDetailTab(null, { available: ['response'] })).toBe('response');
  });

  it('falls back to the default for an unknown or hidden tab', () => {
    expect(resolveDetailTab('nope', { available: [...all] })).toBe('conversation');
    expect(resolveDetailTab('upstream', { available: ['request', 'response'] })).toBe('request');
  });

  it('ignores the old phone-only overview and route values in a saved link', () => {
    expect(resolveDetailTab('overview', { available: [...all] })).toBe('conversation');
    expect(resolveDetailTab('route', { available: [...all] })).toBe('conversation');
  });
});

describe('visibleTabs', () => {
  it('lists only the tabs that have content, in the fixed order', () => {
    expect(visibleTabs({ conversation: true, upstream: false, images: false })).toEqual([
      'conversation',
      'request',
      'response',
    ]);
    expect(visibleTabs({ conversation: false, upstream: true, images: true })).toEqual([
      'request',
      'upstream',
      'response',
      'images',
    ]);
  });
});

describe('tabSearch', () => {
  it('sets the tab and keeps every other param', () => {
    expect(tabSearch('?from=%2Frequests&x=1', 'response')).toBe(
      '?from=%2Frequests&x=1&tab=response',
    );
    expect(tabSearch('?tab=request&from=%2Frequests', 'response')).toBe(
      '?tab=response&from=%2Frequests',
    );
    expect(tabSearch('', 'images')).toBe('?tab=images');
  });
});
