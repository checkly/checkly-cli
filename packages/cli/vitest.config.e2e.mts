import { defineConfig } from 'vitest/config'
import { BaseSequencer, type TestSpecification } from 'vitest/node'

// Vitest starts the largest files first when it has no timings from an earlier
// run, which is always the case in CI. These files are small but take long, so
// they would start late and keep a job waiting for them alone.
const SLOW_SMALL_FILES = [
  'test-retry-timeout.spec.ts',
]

class SlowFilesFirstSequencer extends BaseSequencer {
  async sort (files: TestSpecification[]) {
    const isSlow = (file: TestSpecification) => SLOW_SMALL_FILES.some(name => file.moduleId.endsWith(`/${name}`))
    const sorted = await super.sort(files)
    return [
      ...sorted.filter(file => isSlow(file)),
      ...sorted.filter(file => !isSlow(file)),
    ]
  }
}

export default defineConfig({
  test: {
    globalSetup: ['./src/testing/global-setup.ts'],
    setupFiles: ['./src/testing/clear-git-env.ts'],
    environment: 'node',
    include: [
      './e2e/__tests__/**/*.spec.ts',
    ],
    exclude: [
      '**/fixtures/**',
      '**/node_modules/**',
      '**/dist/**',
    ],
    sequence: { sequencer: SlowFilesFirstSequencer },
    testTimeout: 15000,
    // Hooks do network work (project cleanup sweeps, streamed deletions) and the
    // suite-level `timeout` option covers tests only, so Vitest's 10s default is
    // too tight for them.
    hookTimeout: 120_000,
  },
})
