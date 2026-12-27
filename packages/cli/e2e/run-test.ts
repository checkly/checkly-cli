import { expect } from 'vitest'

import type { FixtureSandbox, RunOptions } from '../src/testing/fixture-sandbox.js'
import { checklyEnv } from './run-checkly'

export async function runTest (fixt: FixtureSandbox, args: string[], options?: RunOptions) {
  const result = await fixt.run('pnpm', [
    'checkly',
    'test',
    ...args,
  ], {
    timeout: 120_000,
    ...options,
    env: {
      ...checklyEnv(),
      ...options?.env,
    },
  })

  if (result.exitCode !== 0) {
    // eslint-disable-next-line no-console
    console.error('stderr', result.stderr)
    // eslint-disable-next-line no-console
    console.error('stdout', result.stdout)
  }

  expect(result.exitCode).toBe(0)

  return result
}
