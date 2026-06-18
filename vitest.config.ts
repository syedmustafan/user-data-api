import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // Isolate each test file in its own forked process. This matters because
    // config.ts reads env vars at import time and timing.ts holds a module-level
    // singleton; per-file isolation gives each suite a clean module registry so
    // env overrides (e.g. relaxed/tight rate limits) do not leak across files.
    pool: 'forks',
    isolate: true,
  },
});
