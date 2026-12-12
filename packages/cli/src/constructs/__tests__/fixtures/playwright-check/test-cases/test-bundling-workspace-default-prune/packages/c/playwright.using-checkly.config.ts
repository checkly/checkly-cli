import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests-using-checkly',
  timeout: 30000,
})
