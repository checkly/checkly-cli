const { test, expect } = require('@playwright/test')
const { parse } = require('csv-parse/sync')

test('parses with csv-parse/sync', () => {
  expect(parse('a,b\n1,2', { columns: true })[0].b).toBe('2')
})
