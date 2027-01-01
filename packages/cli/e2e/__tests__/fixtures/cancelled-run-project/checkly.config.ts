import { defineConfig } from 'checkly'

export default defineConfig({
  projectName: 'Cancelled Run Project',
  logicalId: 'cancelled-run-project',
  repoUrl: 'https://github.com/checkly/checkly-cli',
  checks: {
    checkMatch: '**/*.check.ts',
    playwrightConfigPath: './playwright.config.ts',
  },
  cli: {
    runLocation: 'eu-central-1',
  },
})
