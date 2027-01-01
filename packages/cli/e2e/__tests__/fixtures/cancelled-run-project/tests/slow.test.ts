import { test } from '@playwright/test'

test('takes three minutes', async () => {
  await new Promise(resolve => setTimeout(resolve, 180_000))
})
