import { defineConfig } from 'vitest/config';

// End-to-end suite: runs the compiled dist/ the way an MCP client or npm user would.
// `npm run test:e2e` builds first, so these tests never run against a stale or missing build.
const E2E_TIMEOUT_MS = 30_000;

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/e2e/**/*.test.ts'],
    // Same guard as the main suite: no real network from the test runner.
    setupFiles: ['test/setup.ts'],
    testTimeout: E2E_TIMEOUT_MS,
    hookTimeout: E2E_TIMEOUT_MS,
  },
});
