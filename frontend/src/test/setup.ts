import '@testing-library/jest-dom/vitest'

// jsdom lacks ResizeObserver (used by Radix/virtual-table internals).
// Minimal no-op stub: components only need observe/unobserve/disconnect.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver
}
