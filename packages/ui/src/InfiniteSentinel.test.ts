import { render } from '@testing-library/svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SentinelHarness from './test/SentinelHarness.svelte';

type Callback = (entries: Array<{ isIntersecting: boolean }>) => void;
let observers: Array<{ cb: Callback; disconnected: boolean; options: unknown }> = [];

beforeEach(() => {
  observers = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      entry: { cb: Callback; disconnected: boolean; options: unknown };
      constructor(cb: Callback, options: unknown) {
        this.entry = { cb, disconnected: false, options };
        observers.push(this.entry);
      }
      observe() {}
      unobserve() {}
      disconnect() {
        this.entry.disconnected = true;
      }
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('InfiniteSentinel', () => {
  it('calls onvisible when the marker nears the viewport, using a generous look-ahead', () => {
    const onvisible = vi.fn();
    render(SentinelHarness, { onvisible });
    expect(observers).toHaveLength(1);
    expect(observers[0]?.options).toMatchObject({ rootMargin: expect.stringContaining('px') });
    observers[0]?.cb([{ isIntersecting: false }]);
    expect(onvisible).not.toHaveBeenCalled();
    observers[0]?.cb([{ isIntersecting: true }]);
    expect(onvisible).toHaveBeenCalledTimes(1);
  });

  it('observes again when the list grows, so a marker that stays in view keeps loading', async () => {
    const onvisible = vi.fn();
    const { rerender } = render(SentinelHarness, { onvisible, watch: 1 });
    await rerender({ onvisible, watch: 2 });
    expect(observers).toHaveLength(2);
    expect(observers[0]?.disconnected).toBe(true);
    expect(observers[1]?.disconnected).toBe(false);
  });

  it('does nothing where IntersectionObserver does not exist', () => {
    vi.unstubAllGlobals();
    vi.stubGlobal('IntersectionObserver', undefined);
    const onvisible = vi.fn();
    expect(() => render(SentinelHarness, { onvisible })).not.toThrow();
    expect(onvisible).not.toHaveBeenCalled();
  });
});
