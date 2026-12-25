import axios, { AxiosError, type AxiosInstance, type AxiosResponse } from 'axios'
import { describe, expect, it } from 'vitest'

import { responseErrorInterceptor } from '../api.js'
import { NotFoundError, ServerError } from '../errors.js'
import HeartbeatChecks from '../heartbeat-checks.js'

/** A real axios client, with the CLI's error mapping, whose requests all get this answer. */
function clientAnswering (status: number, body: unknown): AxiosInstance {
  const api = axios.create({
    baseURL: 'https://api.checklyhq.com',
    // eslint-disable-next-line require-await
    adapter: async config => {
      const response = { status, statusText: '', headers: {}, config, data: JSON.stringify(body) } as AxiosResponse
      if (status >= 400) {
        throw new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_RESPONSE', config, {}, response)
      }
      return response
    },
  })
  api.interceptors.response.use(response => response, responseErrorInterceptor)
  return api
}

describe('HeartbeatChecks', () => {
  it('returns the name and ping URL of a heartbeat check', async () => {
    const api = clientAnswering(200, { id: 'hb-1', name: 'Backup', heartbeat: { pingUrl: 'https://ping/1', period: 1 } })

    const { data } = await new HeartbeatChecks(() => api).get('hb-1')

    expect(data).toEqual({ name: 'Backup', pingUrl: 'https://ping/1' })
  })

  it.each([
    [404, 'Not Found', NotFoundError],
    [500, 'Internal Server Error', ServerError],
  ])('fails with the API\'s own error when it answers %i', async (statusCode, error, expected) => {
    const api = clientAnswering(statusCode, { statusCode, error, message: 'said the API' })

    const failure = await new HeartbeatChecks(() => api).get('hb-1').catch(err => err)

    expect(failure).toBeInstanceOf(expected)
    expect(failure.message).toBe('said the API')
  })

  it.each([
    ['another check', { id: 'hb-1', name: 'Backup' }],
    ['a page', '<html></html>'],
    ['nothing', undefined],
  ])('says so when a successful answer is %s', async (_, body) => {
    const api = clientAnswering(200, body)

    await expect(new HeartbeatChecks(() => api).get('hb-1'))
      .rejects.toThrow('The Checkly API answered without a ping URL.')
  })
})
