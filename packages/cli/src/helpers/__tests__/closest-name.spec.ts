import { describe, expect, it } from 'vitest'

import { closestName } from '../closest-name.js'

const properties = ['name', 'activated', 'locations', 'privateLocations', 'tags', 'maxResponseTime', 'headers', 'maxRetries']

describe('closestName', () => {
  it.each([
    ['maxResponseTimeMs', 'maxResponseTime'],
    ['maxresponsetime', 'maxResponseTime'],
    ['header', 'headers'],
    ['maxRetry', 'maxRetries'],
    ['location', 'locations'],
    ['actviated', 'activated'],
    ['tag', 'tags'],
    ['retries', undefined],
    ['timeout', undefined],
  ])('finds for %s: %s', (name, expected) => {
    expect(closestName(name, properties)).toBe(expected)
  })

  it('suggests nothing when two are equally close', () => {
    expect(closestName('us-east-9', ['us-east-1', 'us-east-2'])).toBeUndefined()
  })
})
