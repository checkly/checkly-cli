import { defineConfig } from 'checkly'

// Used by src/services/__tests__/project-parser-constructs-by-path.spec.ts.
export default defineConfig({
  projectName: 'constructs by path project',
  logicalId: 'constructs-by-path-project',
  checks: {
    checkMatch: ['src/**/*.check.{ts,js}'],
    locations: ['eu-west-1'],
  },
})
