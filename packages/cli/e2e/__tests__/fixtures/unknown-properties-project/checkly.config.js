const { defineConfig } = require('checkly')

module.exports = defineConfig({
  projectName: 'Unknown Properties Project',
  logicalId: 'unknown-properties-project',
  checks: {
    checkMatch: '*.check.js',
  },
})
