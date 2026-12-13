import { defineConfig } from 'checkly'

// Used by src/services/__tests__/project-parser-require-constructs.spec.ts.
export default defineConfig({
  projectName: 'require constructs project',
  logicalId: 'require-constructs-project',
  checks: {
    checkMatch: ['src/**/*.check.ts'],
    locations: ['eu-west-1'],
  },
})
