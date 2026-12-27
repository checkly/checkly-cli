import { describe, expect, it, vi } from 'vitest'

import { ValidationError } from '../../../rest/errors.js'
import type { ProjectSync } from '../../../rest/projects.js'
import {
  LaterDeployFieldsFallback,
  rejectsUnknownField,
  stripLaterDeployFields,
  stripUnsupportedDeployFields,
} from '../legacy-payload.js'

/**
 * Taking `constructVariable` and the project's `basePath` back out of a
 * payload for an API that does not know the fields (`legacy-payload.ts`).
 */

const payload: ProjectSync = {
  project: { name: 'My Project', logicalId: 'my-project', basePath: 'packages/web' },
  repoInfo: null,
  resources: [
    {
      logicalId: 'ops',
      type: 'alert-channel',
      member: true,
      sourceFile: 'src/alerts.ts',
      constructVariable: { name: 'ops', file: 'src/alerts.ts', kind: 'named' },
      payload: { address: 'ops@example.com' },
    },
    {
      logicalId: 'api',
      type: 'check',
      member: true,
      sourceFile: 'src/api.check.ts',
      payload: { name: 'API', checkType: 'PLAYWRIGHT', codeBundlePath: 'k', codeBundleSha256: 'c'.repeat(64) },
    },
  ],
}

const refusal = (message: string) => new ValidationError({ statusCode: 400, error: 'Bad Request', message })

describe('stripUnsupportedDeployFields', () => {
  it('takes constructVariable and the project\'s basePath out with the fields of the preview endpoint', () => {
    const stripped = stripUnsupportedDeployFields(payload)
    const [ops] = stripped.resources
    expect(ops).not.toHaveProperty('constructVariable')
    expect(ops).not.toHaveProperty('sourceFile')
    expect(stripped.project).toEqual({ name: 'My Project', logicalId: 'my-project' })
  })
})

describe('stripLaterDeployFields', () => {
  it('takes constructVariable out of every resource and basePath out of the project, and nothing else', () => {
    const stripped = stripLaterDeployFields(payload)

    expect(stripped.project).toEqual({ name: 'My Project', logicalId: 'my-project' })
    expect(payload.project).toHaveProperty('basePath', 'packages/web')

    expect(stripped.resources[0]).toEqual({
      logicalId: 'ops',
      type: 'alert-channel',
      member: true,
      sourceFile: 'src/alerts.ts',
      payload: { address: 'ops@example.com' },
    })
    expect(stripped.resources[1]).toBe(payload.resources[1])
    expect(payload.resources[0]).toHaveProperty('constructVariable')
  })
})

describe('rejectsUnknownField', () => {
  it('recognises a 400 naming the field as not allowed, recognised by the client or raw', () => {
    expect(rejectsUnknownField(refusal('"resources[0].constructVariable" is not allowed'), ['constructVariable']))
      .toBe(true)
    const raw = Object.assign(new Error('request failed'), {
      response: { status: 400, data: { message: '"resources[3].constructVariable" is not allowed' } },
    })
    expect(rejectsUnknownField(raw, ['constructVariable'])).toBe(true)
  })

  it('does not take another field, another refusal or another status for it', () => {
    expect(rejectsUnknownField(refusal('"resources[0].sourceFile" is not allowed'), ['constructVariable'])).toBe(false)
    expect(rejectsUnknownField(refusal('"resources[0].constructVariable.kind" must be one of [named, default, local]'),
      ['constructVariable'])).toBe(false)
    const conflict = Object.assign(new Error('"constructVariable" is not allowed'), { response: { status: 409 } })
    expect(rejectsUnknownField(conflict, ['constructVariable'])).toBe(false)
  })
})

describe('LaterDeployFieldsFallback', () => {
  it('sends the payload as it is while the API accepts it', async () => {
    const fallback = new LaterDeployFieldsFallback()
    const send = vi.fn().mockResolvedValue('ok')

    expect(await fallback.send(() => payload, send)).toBe('ok')

    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0][0]).toBe(payload)
  })

  it('resends once without constructVariable when the API refuses it, and leaves it out from then on', async () => {
    const fallback = new LaterDeployFieldsFallback()
    const send = vi.fn()
      .mockRejectedValueOnce(refusal('"resources[0].constructVariable" is not allowed'))
      .mockResolvedValue('ok')

    expect(await fallback.send(() => payload, send)).toBe('ok')
    expect(await fallback.send(() => payload, send)).toBe('ok')

    expect(send).toHaveBeenCalledTimes(3)
    expect(send.mock.calls[0][0].resources[0]).toHaveProperty('constructVariable')
    for (const [sent] of send.mock.calls.slice(1)) {
      expect(sent.resources[0]).not.toHaveProperty('constructVariable')
      // The content hashes stay, unlike in the older form.
      expect(sent.resources[1].payload.codeBundleSha256).toBe('c'.repeat(64))
    }
  })

  it('resends without constructVariable when the API refuses a value of it', async () => {
    const fallback = new LaterDeployFieldsFallback()
    const send = vi.fn()
      .mockRejectedValueOnce(refusal('"resources[0].constructVariable.name" with value "café" fails to match the required pattern'))
      .mockResolvedValue('ok')

    expect(await fallback.send(() => payload, send)).toBe('ok')

    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1][0].resources[0]).not.toHaveProperty('constructVariable')
  })

  it('passes on a refusal of another field without resending', async () => {
    const fallback = new LaterDeployFieldsFallback()
    const err = refusal('"resources[0].sourceFile" is not allowed')
    const send = vi.fn().mockRejectedValue(err)

    await expect(fallback.send(() => payload, send)).rejects.toBe(err)

    expect(send).toHaveBeenCalledOnce()
    // Nothing was refused, so the next request still carries the field.
    send.mockResolvedValue('ok')
    await fallback.send(() => payload, send)
    expect(send.mock.calls[1][0]).toBe(payload)
  })

  it('passes on the refusal of the resent payload, and resends only once', async () => {
    const fallback = new LaterDeployFieldsFallback()
    const second = refusal('"resources[0].sourceFile" is not allowed')
    const send = vi.fn()
      .mockRejectedValueOnce(refusal('"resources[0].constructVariable" is not allowed'))
      .mockRejectedValueOnce(second)

    await expect(fallback.send(() => payload, send)).rejects.toBe(second)

    expect(send).toHaveBeenCalledTimes(2)
  })

  it('passes on a second refusal of a field it already left out', async () => {
    const fallback = new LaterDeployFieldsFallback()
    const second = refusal('"resources[0].constructVariable" is not allowed')
    const send = vi.fn()
      .mockRejectedValueOnce(refusal('"resources[0].constructVariable" is not allowed'))
      .mockRejectedValueOnce(second)

    await expect(fallback.send(() => payload, send)).rejects.toBe(second)

    expect(send).toHaveBeenCalledTimes(2)
  })

  it('leaves out the other field too when the resent payload is refused for it, so an API that knows neither is asked twice more', async () => {
    for (const first of ['"resources[0].constructVariable" is not allowed', '"project.basePath" is not allowed']) {
      const fallback = new LaterDeployFieldsFallback()
      // An API that knows neither field reports one unknown key at a time.
      const send = vi.fn((sent: ProjectSync) => {
        if ('basePath' in sent.project) {
          return Promise.reject(refusal('"project.basePath" is not allowed'))
        }
        if (sent.resources.some(resource => 'constructVariable' in resource)) {
          return Promise.reject(refusal('"resources[0].constructVariable" is not allowed'))
        }
        return Promise.resolve('ok')
      })
      send.mockRejectedValueOnce(refusal(first))

      expect(await fallback.send(() => payload, send), first).toBe('ok')

      expect(send, first).toHaveBeenCalledTimes(3)
      // The first resend leaves out only the field the refusal named.
      const [resent] = send.mock.calls[1]
      expect('basePath' in resent.project, first).toBe(!first.includes('basePath'))
      expect('constructVariable' in resent.resources[0], first).toBe(!first.includes('constructVariable'))
      const [last] = send.mock.calls[2]
      expect(last.project).not.toHaveProperty('basePath')
      expect(last.resources[0]).not.toHaveProperty('constructVariable')
      // Later requests leave out both from the start.
      await fallback.send(() => payload, send)
      expect(send, first).toHaveBeenCalledTimes(4)
    }
  })

  it('resends without basePath alone when the API refuses a value of it', async () => {
    const fallback = new LaterDeployFieldsFallback()
    const send = vi.fn()
      .mockRejectedValueOnce(refusal('"project.basePath" must be a path relative to the repository root'))
      .mockResolvedValue('ok')

    expect(await fallback.send(() => payload, send)).toBe('ok')

    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1][0].project).not.toHaveProperty('basePath')
    // A refused base path does not take the construct variables with it.
    expect(send.mock.calls[1][0].resources[0]).toHaveProperty('constructVariable')
  })

  it('resends without constructVariable alone when the API refuses a value of it', async () => {
    const fallback = new LaterDeployFieldsFallback()
    const send = vi.fn()
      .mockRejectedValueOnce(refusal('"resources[0].constructVariable.name" with value "café" fails to match the required pattern'))
      .mockResolvedValue('ok')

    expect(await fallback.send(() => payload, send)).toBe('ok')

    expect(send.mock.calls[1][0].project).toHaveProperty('basePath', 'packages/web')
  })
})
