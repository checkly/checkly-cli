const { ApiCheck } = require('checkly/constructs')

// JavaScript, so nothing but the CLI checks these.
new ApiCheck('unknown-properties', {
  name: 'Unknown properties',
  activated: false,
  maxResponseTimeMs: 2000,
  locations: [process.env.CHECK_LOCATION ?? 'us-east-1'],
  request: {
    url: 'https://example.com',
    method: 'GET',
    header: [],
  },
})
