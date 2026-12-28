import { defineConfig } from '@playwright/test'

// Two attempts, so that the result holds the same error twice.
export default defineConfig({
  testDir: './tests',
  testMatch: 'failing.test.ts',
  retries: 1,
  projects: [{ name: 'chromium' }],
})
