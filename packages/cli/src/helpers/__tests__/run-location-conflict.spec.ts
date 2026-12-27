import { describe, expect, it } from 'vitest'

import Trigger from '../../commands/trigger.js'
import { prepareRunLocation } from '../test-helper.js'

const locations = { runLocation: 'eu-west-1', privateRunLocation: 'my-office' } as const

describe('a config with both a public and a private run location', () => {
  it.each([
    ['test', () => prepareRunLocation(locations, {}, {} as any, 'account-id')],
    ['trigger', () => Trigger.prototype.prepareRunLocation(locations)],
  ])('names both locations in the error of checkly %s', async (_, run) => {
    await expect(run()).rejects.toThrow(
      /Please only specify one run location\. The configured locations were "eu-west-1" and "my-office"\.$/,
    )
  })
})
