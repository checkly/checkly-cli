import { defineConfig } from 'checkly'

export default defineConfig({
  projectName: 'Failing Checks Project',
  logicalId: process.env.EXECUTION_ID!,
  repoUrl: 'https://github.com/checkly/checkly-cli',
  checks: {
    checkMatch: '**/*.check.ts',
  },
})
