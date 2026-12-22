import { render } from '@testing-library/svelte';
import { get } from 'svelte/store';
import { describe, expect, it } from 'vitest';
import { canvasActive, registerCanvasPage } from './canvas.js';
import CanvasPageHarness from './test/CanvasPageHarness.svelte';

describe('canvas registry', () => {
  it('is on while a canvas page is mounted and off when none is', () => {
    expect(get(canvasActive)).toBe(0);
    const unregister = registerCanvasPage();
    expect(get(canvasActive)).toBe(1);
    unregister();
    expect(get(canvasActive)).toBe(0);
  });

  it('counts overlapping pages, so a route change does not flicker the grey off', () => {
    const outgoing = registerCanvasPage();
    const incoming = registerCanvasPage();
    outgoing();
    expect(get(canvasActive)).toBe(1);
    incoming();
    expect(get(canvasActive)).toBe(0);
  });

  it('registers from a canvas Page and leaves again on unmount; a plain Page never registers', () => {
    const plain = render(CanvasPageHarness, { canvas: false });
    expect(get(canvasActive)).toBe(0);
    plain.unmount();
    const canvas = render(CanvasPageHarness, { canvas: true });
    expect(get(canvasActive)).toBe(1);
    canvas.unmount();
    expect(get(canvasActive)).toBe(0);
  });
});
