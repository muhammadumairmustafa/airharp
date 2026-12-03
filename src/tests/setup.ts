import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// jsdom does not implement canvas.getContext by default; return null cleanly so
// WebGL2 capability detection reports unavailable without noisy stderr output.
Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
  configurable: true,
  value: vi.fn(() => null),
});

afterEach(() => {
  cleanup();
});
