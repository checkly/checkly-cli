/* eslint-disable no-new */
import { Engine, PlaywrightCheck } from 'checkly/constructs'

new PlaywrightCheck('slow-suite', {
  name: 'slow-suite',
  playwrightConfigPath: './playwright.config.ts',
  engine: Engine.node('22'),
  locations: ['eu-central-1'],
})
