import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // The e2e suite runs against the built dist/ through vitest.e2e.config.ts (npm run test:e2e).
    exclude: [...configDefaults.exclude, 'test/e2e/**'],
    // Makes any real fetch fail, so no test can reach the network by accident.
    setupFiles: ['test/setup.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // index.ts only runs in child processes (stdio tests), which v8 coverage cannot see.
      exclude: ['src/index.ts'],
      reporter: ['text', 'html', 'lcov'],
      // `npm run test:coverage` fails when any of these drops. The tools are the public surface
      // the MCP client calls, so they get a stricter bar than the rest of the code.
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 75,
        statements: 80,
        'src/tools/**/*.ts': { lines: 85, functions: 85, branches: 85, statements: 85 },
      },
    },
  },
});
