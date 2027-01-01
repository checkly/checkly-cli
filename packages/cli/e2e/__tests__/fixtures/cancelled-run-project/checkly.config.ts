import { defineConfig } from 'checkly'

export default defineConfig({
  projectName: 'Cancelled Run Project',
  logicalId: 'cancelled-run-project',
  repoUrl: 'https://github.com/checkly/checkly-cli',
  checks: {
    // Makes the suite a check of its own, for `checkly test`.
    playwrightConfigPath: './playwright.config.ts',
  },
  cli: {
    runLocation: 'eu-central-1',
  },
})
