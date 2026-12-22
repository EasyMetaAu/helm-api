import { get, writable } from 'svelte/store';
import { describe, expect, it } from 'vitest';
import { bindUiEnv, locale, t, type TranslateFn } from './env.js';

describe('ui env', () => {
  it('reads as English with {var} interpolation until an app binds its own', () => {
    expect(get(t)('Errors: {count}', { count: 3 })).toBe('Errors: 3');
    expect(get(t)('Missing {gone}', {})).toBe('Missing ');
    expect(get(locale)).toBe('en');
  });

  it('follows the stores the app binds and stops after the unbind', () => {
    const appT = writable<TranslateFn>((key) => `[zh] ${key}`);
    const appLocale = writable('zh-hans');
    const unbind = bindUiEnv({ t: appT, locale: appLocale });

    expect(get(t)('Save')).toBe('[zh] Save');
    expect(get(locale)).toBe('zh-hans');

    appLocale.set('ja');
    appT.set((key) => `[ja] ${key}`);
    expect(get(t)('Save')).toBe('[ja] Save');
    expect(get(locale)).toBe('ja');

    unbind();
    appLocale.set('ko');
    expect(get(locale)).toBe('ja');
  });
});
