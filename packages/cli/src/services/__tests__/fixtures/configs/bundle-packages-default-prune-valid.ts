import { defineConfig } from 'checkly'

const config = defineConfig({
  projectName: 'test-config-project',
  logicalId: 'test-config-project',
  bundle: {
    packages: {
      defaultPrune: false,
    },
  },
})

export default config
