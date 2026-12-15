import { describe, expect, it, vi } from 'vitest'

import { ValidationError } from '../../../rest/errors.js'
import type { ProjectSync } from '../../../rest/projects.js'
import {
  ConstructVariableFallback,
  rejectsUnknownField,
  stripConstructVariables,
  stripUnsupportedDeployFields,
} from '../legacy-payload.js'

/**
 * Taking `constructVariable` back out of a payload for an API that does not
 * know the field (`legacy-payload.ts`).
 */

const payload: ProjectSync = {
  project: { name: 'My Project', logicalId: 'my-project' },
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
  it('takes constructVariable out with the fields of the preview endpoint', () => {
    const [ops] = stripUnsupportedDeployFields(payload).resources
    expect(ops).not.toHaveProperty('constructVariable')
    expect(ops).not.toHaveProperty('sourceFile')
  })
})

describe('stripConstructVariables', () => {
  it('takes constructVariable out of every resource, and nothing else', () => {
    const stripped = stripConstructVariables(payload)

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

describe('ConstructVariableFallback', () => {
  it('sends the payload as it is while the API accepts it', async () => {
    const fallback = new ConstructVariableFallback()
    const send = vi.fn().mockResolvedValue('ok')

    expect(await fallback.send(() => payload, send)).toBe('ok')

    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0][0]).toBe(payload)
  })

  it('resends once without constructVariable when the API refuses it, and leaves it out from then on', async () => {
    const fallback = new ConstructVariableFallback()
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
    const fallback = new ConstructVariableFallback()
    const send = vi.fn()
      .mockRejectedValueOnce(refusal('"resources[0].constructVariable.name" with value "café" fails to match the required pattern'))
      .mockResolvedValue('ok')

    expect(await fallback.send(() => payload, send)).toBe('ok')

    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1][0].resources[0]).not.toHaveProperty('constructVariable')
  })

  it('passes on a refusal of another field without resending', async () => {
    const fallback = new ConstructVariableFallback()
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
    const fallback = new ConstructVariableFallback()
    const second = refusal('"resources[0].sourceFile" is not allowed')
    const send = vi.fn()
      .mockRejectedValueOnce(refusal('"resources[0].constructVariable" is not allowed'))
      .mockRejectedValueOnce(second)

    await expect(fallback.send(() => payload, send)).rejects.toBe(second)

    expect(send).toHaveBeenCalledTimes(2)
  })
})
