import { test, expect } from '@playwright/test'

test('does not load checkly', async () => {
  expect(1 + 1).toBe(2)
})
