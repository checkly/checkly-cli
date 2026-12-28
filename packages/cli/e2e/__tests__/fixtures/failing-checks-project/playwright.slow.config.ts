import { defineConfig } from '@playwright/test'

// Runs long enough to be cancelled.
export default defineConfig({
  testDir: './tests',
  testMatch: 'slow.test.ts',
  timeout: 200_000,
  projects: [{ name: 'chromium' }],
})
