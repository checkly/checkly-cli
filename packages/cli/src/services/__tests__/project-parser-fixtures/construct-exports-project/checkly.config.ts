import { defineConfig } from 'checkly'

// Used by src/services/__tests__/project-parser-construct-exports.spec.ts.
export default defineConfig({
  projectName: 'construct exports project',
  logicalId: 'construct-exports-project',
  checks: {
    checkMatch: ['src/**/*.check.ts', 'src/**/*.check.mjs', 'src/**/*.check.cjs'],
    locations: ['eu-west-1'],
  },
})
