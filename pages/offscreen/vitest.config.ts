import { defineConfig } from 'vitest/config';

// Unit tests are pure logic; keep them independent of the extension build config.
export default defineConfig({
  test: { include: ['src/**/*.test.ts'] },
});
