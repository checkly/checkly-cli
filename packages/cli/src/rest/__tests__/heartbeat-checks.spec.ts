import axios, { AxiosError, type AxiosInstance, type AxiosResponse } from 'axios'
import { describe, expect, it } from 'vitest'

import { responseErrorInterceptor } from '../api.js'
import { NotFoundError, ServerError } from '../errors.js'
import HeartbeatChecks from '../heartbeat-checks.js'
import { createRetryInterceptor } from '../retry.js'

type Answer = [status: number, body: unknown]

/**
 * A real axios client, with the CLI's retries and error mapping, whose requests
 * get these answers in turn, the last one from then on.
 */
function clientAnswering (...answers: Answer[]): AxiosInstance {
  let requests = 0
  const api = axios.create({
    baseURL: 'https://api.checklyhq.com',
    // eslint-disable-next-line require-await
    adapter: async config => {
      const [status, body] = answers[Math.min(requests++, answers.length - 1)]
      const response = { status, statusText: '', headers: {}, config, data: JSON.stringify(body) } as AxiosResponse
      if (status >= 400) {
        throw new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_RESPONSE', config, {}, response)
      }
      return response
    },
  })
  api.interceptors.response.use(undefined, createRetryInterceptor(api, { sleep: () => Promise.resolve() }))
  api.interceptors.response.use(undefined, responseErrorInterceptor)
  return api
}

const heartbeatCheck = { id: 'hb-1', name: 'Backup', heartbeat: { pingUrl: 'https://ping/1', period: 1 } }

describe('HeartbeatChecks', () => {
  it('returns the name and ping URL of a heartbeat check', async () => {
    const api = clientAnswering([200, heartbeatCheck])

    const { data } = await new HeartbeatChecks(() => api).get('hb-1')

    expect(data).toEqual({ name: 'Backup', pingUrl: 'https://ping/1' })
  })

  it.each([
    [404, 'Not Found', NotFoundError],
    [500, 'Internal Server Error', ServerError],
  ])('fails with the API\'s own error when it answers %i', async (statusCode, error, expected) => {
    const api = clientAnswering([statusCode, { statusCode, error, message: 'said the API' }])

    const failure = await new HeartbeatChecks(() => api).get('hb-1').catch(err => err)

    expect(failure).toBeInstanceOf(expected)
    expect(failure.message).toBe('said the API')
  })

  it.each([
    [429, 'Too Many Requests'],
    [502, 'Bad Gateway'],
  ])('asks again after a %i', async (statusCode, error) => {
    const api = clientAnswering([statusCode, { statusCode, error, message: 'said the API' }], [200, heartbeatCheck])

    const { data } = await new HeartbeatChecks(() => api).get('hb-1')

    expect(data).toEqual({ name: 'Backup', pingUrl: 'https://ping/1' })
  })

  it.each([
    ['another check', { id: 'hb-1', name: 'Backup' }],
    ['a page', '<html></html>'],
    ['nothing', undefined],
  ])('says so when a successful answer is %s', async (_, body) => {
    const api = clientAnswering([200, body])

    await expect(new HeartbeatChecks(() => api).get('hb-1'))
      .rejects.toThrow('The Checkly API answered without a ping URL.')
  })
})
