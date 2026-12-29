import path from 'node:path'

import { ExecaError } from 'execa'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'

import { FixtureSandbox } from '../../src/testing/fixture-sandbox'
import { runCheckly } from '../run-checkly'

describe('validate', () => {
  describe('config', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'fixtures', 'allowed-config-file-constructs'),
      })
    }, 180_000)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('should let allowed constructs to be used in config file', async () => {
      await runCheckly(fixt, ['validate'])
    })
  })

  describe('unknown properties', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'fixtures', 'unknown-properties-project'),
      })
    }, 180_000)

    afterAll(async () => {
      await fixt?.destroy()
    })

    async function validate (env?: Record<string, string>): Promise<ExecaError> {
      try {
        await runCheckly(fixt, ['validate'], { env })
      } catch (err) {
        return err as ExecaError
      }
      throw new Error('Expected "checkly validate" to fail')
    }

    it('should fail and name the closest property', async () => {
      const { exitCode, stderr } = await validate()

      expect(exitCode).toBe(1)
      expect(stderr).toContain('Property "maxResponseTimeMs" does not exist in ApiCheck')
      expect(stderr).toContain('Did you mean "maxResponseTime"?')
      expect(stderr).toContain('Did you mean "request.headers"?')
      expect(stderr).not.toContain('Checkly has no location')
    })

    it('should look up a location the CLI does not know', async () => {
      const { stderr } = await validate({ CHECK_LOCATION: 'us-east-9' })

      expect(stderr).toContain('Checkly has no location "us-east-9"')
    })

    it('should only warn about them on deploy', async () => {
      const { stderr } = await runCheckly(fixt, ['deploy', '--preview'])

      expect(stderr).toContain('Property "maxResponseTimeMs" does not exist in ApiCheck')
      expect(stderr).toContain('"checkly validate" reports this as an error')
    })
  })
})
