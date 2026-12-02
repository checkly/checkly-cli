import { defineConfig } from 'checkly'

const config = defineConfig({
  projectName: 'missing secret project',
  logicalId: 'missing-secret-project-id',
  repoUrl: 'https://github.com/checkly/checkly-cli',
})

export default config
