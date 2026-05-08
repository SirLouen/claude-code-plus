import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Pure-function tests run in plain Node. We can add `environment: 'happy-dom'`
    // later when we want to test DOM-touching code.
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Don't run the extension's own dist artifacts.
    exclude: ['node_modules', 'out', 'media'],
    reporters: ['default'],
  },
});
