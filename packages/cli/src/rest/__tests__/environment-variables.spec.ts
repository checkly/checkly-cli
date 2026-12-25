import type { AxiosInstance } from 'axios'
import { describe, expect, it, vi } from 'vitest'

import EnvironmentVariables from '../environment-variables.js'

describe('EnvironmentVariables', () => {
  // Without escaping, `FOO#1` and `FOO?x` address the variable `FOO`.
  it.each([
    ['FOO', '/v1/variables/FOO'],
    ['FOO#1', '/v1/variables/FOO%231'],
    ['FOO?x', '/v1/variables/FOO%3Fx'],
    ['A/B', '/v1/variables/A%2FB'],
    ['50%', '/v1/variables/50%25'],
  ])('addresses exactly the variable %s', async (key, url) => {
    const api = {
      get: vi.fn().mockResolvedValue({}),
      put: vi.fn().mockResolvedValue({}),
      delete: vi.fn().mockResolvedValue({}),
    }
    const environmentVariables = new EnvironmentVariables(() => api as unknown as AxiosInstance)

    await environmentVariables.get(key)
    await environmentVariables.update(key, 'value')
    await environmentVariables.delete(key)

    expect(api.get).toHaveBeenCalledWith(url)
    expect(api.put).toHaveBeenCalledWith(url, { value: 'value', locked: false, secret: false })
    expect(api.delete).toHaveBeenCalledWith(url)
  })
})
