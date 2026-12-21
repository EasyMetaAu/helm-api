import '@testing-library/jest-dom/vitest';

// jsdom has no Popover API, ResizeObserver or scrollIntoView. The components feature-detect
// the Popover API; the others are stubbed as no-ops.
if (typeof Element !== 'undefined' && typeof Element.prototype.scrollIntoView !== 'function') {
  Element.prototype.scrollIntoView = () => {};
}
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
