/* eslint-disable no-new */
import {
  ApiCheck,
  AssertionBuilder,
  Engine,
  Frequency,
  PlaywrightCheck,
  TcpMonitor,
  UrlAssertionBuilder,
  UrlMonitor,
} from 'checkly/constructs'

// `checkly checks run` takes activated checks only. Muted, so that no run alerts.
const common = {
  activated: true,
  muted: true,
  frequency: Frequency.EVERY_24H,
  locations: ['eu-central-1' as const],
  tags: [process.env.EXECUTION_ID!],
}

new ApiCheck('api-assertion', {
  ...common,
  name: 'api-assertion',
  request: {
    method: 'GET',
    url: 'https://api.checklyhq.com/v1/locations',
    assertions: [
      AssertionBuilder.statusCode().equals(201),
      AssertionBuilder.statusCode().lessThan(500),
      AssertionBuilder.jsonBody('$.length').equals(0),
    ],
  },
})

new UrlMonitor('url-assertion', {
  ...common,
  name: 'url-assertion',
  request: {
    url: 'https://www.google.com',
    assertions: [UrlAssertionBuilder.statusCode().equals(201)],
  },
})

new UrlMonitor('url-not-found', {
  ...common,
  name: 'url-not-found',
  request: { url: 'https://www.google.com/this-page-does-not-exist' },
})

new TcpMonitor('tcp-refused', {
  ...common,
  name: 'tcp-refused',
  request: { hostname: '127.0.0.1', port: 12345 },
})

new PlaywrightCheck('playwright-suite', {
  ...common,
  name: 'playwright-suite',
  playwrightConfigPath: './playwright.config.ts',
  engine: Engine.node('22'),
})

// With a tag of its own, as the test cancels its run.
new PlaywrightCheck('playwright-cancelled', {
  ...common,
  tags: [`${process.env.EXECUTION_ID!}-cancelled`],
  name: 'playwright-cancelled',
  playwrightConfigPath: './playwright.slow.config.ts',
  engine: Engine.node('22'),
})
