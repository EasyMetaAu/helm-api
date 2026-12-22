import '@testing-library/jest-dom/vitest';

// Some jsdom builds expose no usable localStorage without a URL; the shell remembers its
// sidebar state there, so give those tests an in-memory one.
function hasUsableLocalStorage(): boolean {
  try {
    return typeof localStorage !== 'undefined' && typeof localStorage.clear === 'function';
  } catch {
    return false;
  }
}
if (!hasUsableLocalStorage()) {
  const backing = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return backing.size;
    },
    clear: () => backing.clear(),
    getItem: (key) => backing.get(key) ?? null,
    key: (index) => Array.from(backing.keys())[index] ?? null,
    removeItem: (key) => void backing.delete(key),
    setItem: (key, value) => void backing.set(key, String(value)),
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  if (typeof window !== 'undefined') {
    Object.defineProperty(window, 'localStorage', { configurable: true, value: storage });
  }
}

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

// The chart library reads window.matchMedia when it is imported, and the package index imports
// the chart components, so any test that imports `@helm/ui` needs it. jsdom has none.
if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
