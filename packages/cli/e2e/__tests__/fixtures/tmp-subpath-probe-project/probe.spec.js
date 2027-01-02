const { test } = require('@playwright/test')

const names = [
  'mysql2', 'mysql2/promise', 'csv-parse', 'csv-parse/sync', 'csv-parse/stream', '@clerk/testing',
  '@clerk/testing/playwright', 'protobufjs', 'protobufjs/minimal', 'protobufjs/light', 'axios', 'axios/lib/axios',
  'dotenv/config', 'date-fns/format', 'lodash/get', 'fs/promises', 'node:fs/promises', 'timers/promises',
  'stream/promises', 'dns/promises', 'assert/strict',
]
const results = names.map(name => {
  try {
    return `${name}=${typeof require(name)}`
  } catch {
    return `${name}=REFUSED`
  }
})

test('probe', () => {
  throw new Error(`PROBE ${results.join(' ')}`)
})
