import { test, expect } from '@playwright/test'
import { Frequency } from 'checkly/constructs'

test('loads checkly at run time', async () => {
  expect(Frequency.EVERY_5M).toBeDefined()
})
