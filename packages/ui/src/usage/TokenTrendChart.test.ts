import { render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TokenTrendChart from './TokenTrendChart.svelte';

// The REAL LayerChart is used (a mock could not draw a negative rect). It reads
// window.matchMedia at import time and jsdom has none, so stub it before the imports run.
vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
    onchange: null,
  })) as unknown as typeof window.matchMedia;
});

const points = Array.from({ length: 6 }, (_, i) => ({
  date: new Date(Date.UTC(2026, 11, 22, i)),
  input: 1000 * (i + 1),
  output: 50 * (i + 1),
  cached: 400 * (i + 1),
  cost: 0.01 * (i + 1),
}));

// jsdom has no layout, so every box measures 0 x 0: exactly the moment a real browser has
// before the first layout pass. A chart that draws then computes `height - padding` < 0, and
// Chrome logs "<rect> attribute height: A negative value is not valid".
const negativeSizes = (root: HTMLElement): string[] =>
  [...root.querySelectorAll('rect, svg')]
    .flatMap((el) => ['width', 'height'].map((name) => [el, name, el.getAttribute(name)] as const))
    .filter(([, , value]) => value !== null && Number.parseFloat(value) < 0)
    .map(([el, name, value]) => `${el.tagName} ${name}=${value}`);

// A real browser can measure a box wide but 0 tall: the chart wrapper has only a min-height, so
// a child with `height: 100%` resolves to 0. Stub the measured box size to reproduce that.
class ImmediateResizeObserver {
  constructor(private cb: ResizeObserverCallback) {}
  observe(target: Element) {
    this.cb(
      [{ target, contentRect: target.getBoundingClientRect() } as unknown as ResizeObserverEntry],
      this as unknown as ResizeObserver,
    );
  }
  unobserve() {}
  disconnect() {}
}
const measure = (width: number, height: number) => {
  const rect = { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0 };
  vi.stubGlobal('ResizeObserver', ImmediateResizeObserver);
  for (const [prop, value] of [
    ['clientWidth', width],
    ['clientHeight', height],
    ['offsetWidth', width],
    ['offsetHeight', height],
  ] as const) {
    vi.spyOn(HTMLElement.prototype, prop, 'get').mockReturnValue(value);
  }
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    ...rect,
    toJSON: () => rect,
  } as DOMRect);
};
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('TokenTrendChart before it has a size', () => {
  it('draws no negative dimensions in a box that is wide but 0 tall', () => {
    measure(600, 0);
    const { container } = render(TokenTrendChart, { points, bucket: 'hour' });
    expect(negativeSizes(container)).toEqual([]);
  });

  it('draws no negative dimensions while its boxes measure 0', () => {
    const { container } = render(TokenTrendChart, { points, bucket: 'hour' });
    expect(screen.getByTestId('token-trend')).toBeInTheDocument();
    expect(negativeSizes(container)).toEqual([]);
  });

  it('draws both charts once the boxes have a real size', () => {
    measure(600, 300);
    const { container } = render(TokenTrendChart, { points, bucket: 'hour' });
    expect(container.querySelectorAll('svg').length).toBeGreaterThanOrEqual(2);
    expect(negativeSizes(container)).toEqual([]);
  });

  it('draws nothing (and no error) for an empty window', () => {
    const { container } = render(TokenTrendChart, { points: [], bucket: 'hour' });
    expect(negativeSizes(container)).toEqual([]);
  });

  it('keeps its test hooks while waiting for a size', () => {
    render(TokenTrendChart, { points, bucket: 'hour' });
    expect(screen.getByTestId('token-trend-output')).toBeInTheDocument();
  });
});
