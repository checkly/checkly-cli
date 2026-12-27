import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globalSetup: ['./src/testing/global-setup.ts'],
    setupFiles: ['./src/testing/clear-git-env.ts'],
    environment: 'node',
    include: [
      './e2e/__tests__/git-metadata.spec.ts', './e2e/__tests__/help.spec.ts', './e2e/__tests__/command-not-found.spec.ts',
    ],
    exclude: [
      '**/fixtures/**',
      '**/node_modules/**',
      '**/dist/**',
    ],
    testTimeout: 15000,
    // Hooks do network work (project cleanup sweeps, streamed deletions) and the
    // suite-level `timeout` option covers tests only, so Vitest's 10s default is
    // too tight for them.
    hookTimeout: 120_000,
  },
})
