import { describe, expect, it } from 'vitest';
import { resolveDetailTab, tabSearch, visibleTabs } from './detail-tabs.js';

const all = ['conversation', 'request', 'upstream', 'response', 'images'] as const;

describe('resolveDetailTab', () => {
  it('honours a valid ?tab= that is available', () => {
    expect(resolveDetailTab('response', { available: [...all], phone: false })).toBe('response');
    expect(resolveDetailTab('images', { available: [...all], phone: true })).toBe('images');
  });

  it('defaults to the conversation, else the raw request, else the first available tab', () => {
    expect(resolveDetailTab(null, { available: [...all], phone: false })).toBe('conversation');
    expect(resolveDetailTab(null, { available: ['request', 'response'], phone: false })).toBe(
      'request',
    );
    expect(resolveDetailTab(null, { available: ['response'], phone: false })).toBe('response');
  });

  it('falls back to the default for an unknown or hidden tab', () => {
    expect(resolveDetailTab('nope', { available: [...all], phone: false })).toBe('conversation');
    expect(resolveDetailTab('upstream', { available: ['request', 'response'], phone: false })).toBe(
      'request',
    );
    expect(resolveDetailTab('images', { available: ['request', 'response'], phone: true })).toBe(
      'overview',
    );
  });

  it('treats overview and route as ordinary content on a wide screen, where both are always visible', () => {
    expect(resolveDetailTab('overview', { available: [...all], phone: false })).toBe(
      'conversation',
    );
    expect(resolveDetailTab('route', { available: [...all], phone: false })).toBe('conversation');
  });

  it('starts on the overview on a phone and allows overview and route', () => {
    expect(resolveDetailTab(null, { available: [...all], phone: true })).toBe('overview');
    expect(resolveDetailTab('route', { available: [...all], phone: true })).toBe('route');
    expect(resolveDetailTab('overview', { available: [...all], phone: true })).toBe('overview');
  });
});

describe('visibleTabs', () => {
  it('lists only the tabs that have content, in the fixed order', () => {
    expect(
      visibleTabs({ conversation: true, upstream: false, images: false, phone: false }),
    ).toEqual(['conversation', 'request', 'response']);
    expect(
      visibleTabs({ conversation: false, upstream: true, images: true, phone: false }),
    ).toEqual(['request', 'upstream', 'response', 'images']);
  });

  it('puts the overview and route sub-tabs first on a phone', () => {
    expect(
      visibleTabs({ conversation: true, upstream: false, images: false, phone: true }),
    ).toEqual(['overview', 'route', 'conversation', 'request', 'response']);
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
