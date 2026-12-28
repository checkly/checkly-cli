import { defineConfig } from '@playwright/test'

// Two attempts, so that the result holds the same error twice.
export default defineConfig({
  testDir: './tests',
  retries: 1,
  projects: [{ name: 'chromium' }],
})
