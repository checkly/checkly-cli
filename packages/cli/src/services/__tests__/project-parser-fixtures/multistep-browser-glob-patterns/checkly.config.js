import { defineConfig } from 'checkly'

const config = defineConfig({
  projectName: 'glob project',
  logicalId: 'glob-project-id',
  repoUrl: 'https://github.com/checkly/checkly-cli',
  checks: {
    frequency: 10,
    locations: ['eu-central-1'],
    tags: ['shared'],
    browserChecks: {
      frequency: 30,
      tags: ['browser'],
      testMatch: ['**/__checks__/browser/*.spec.js'],
    },
    multiStepChecks: {
      frequency: 60,
      tags: ['multistep'],
      testMatch: ['**/__checks__/multistep/*.spec.js'],
    },
  },
})

export default config
