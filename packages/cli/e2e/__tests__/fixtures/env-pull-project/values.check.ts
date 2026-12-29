/* eslint-disable no-new */
import { BrowserCheck } from 'checkly/constructs'

// The names and values the check has to find in its environment, as JSON.
const expected = process.env.EXPECTED_VALUES

new BrowserCheck('env-pull-values', {
  name: 'Values from the pulled file',
  code: {
    content: `import { test, expect } from '@playwright/test'
test('has the values as they were stored', () => {
  for (const [name, value] of Object.entries(${expected})) {
    expect(process.env[name]).toBe(value)
  }
})
`,
  },
})
