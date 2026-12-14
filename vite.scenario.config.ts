import { defineConfig } from 'vitest/config';

// Long-running headless scenarios (not part of `npm test`).
export default defineConfig({
  test: { include: ['src/**/*.scenario.ts'], testTimeout: 900_000, reporters: ['verbose'] },
});
