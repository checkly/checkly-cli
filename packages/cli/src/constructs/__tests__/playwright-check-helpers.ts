import { expect } from 'vitest'
import { list } from 'tar'

import { FixtureSandbox, RunOptions } from '../../testing/fixture-sandbox.js'
import { ParseProjectOutput } from '../../commands/debug/parse-project.js'

export async function parseProject (
  fixt: FixtureSandbox,
  ...args: string[]
): Promise<ParseProjectOutput & { stderr: string }> {
  return await parseProjectWithOptions(fixt, {}, ...args)
}

export async function parseProjectWithOptions (
  fixt: FixtureSandbox,
  options: RunOptions,
  ...args: string[]
): Promise<ParseProjectOutput & { stderr: string }> {
  const result = await fixt.run('pnpm', [
    'checkly',
    'debug',
    'parse-project',
    ...args,
  ], options)

  if (result.exitCode !== 0) {
    // eslint-disable-next-line no-console
    console.error('stderr', result.stderr)
    // eslint-disable-next-line no-console
    console.error('stdout', result.stdout)
  }

  expect(result.exitCode).toBe(0)

  const output: ParseProjectOutput = JSON.parse(result.stdout)

  return { ...output, stderr: String(result.stderr ?? '') }
}

export async function listTarFiles (filePath: string): Promise<string[]> {
  const filenames: string[] = []
  await list({
    file: filePath,
    onEntry: entry => filenames.push(entry.path),
  })
  return filenames
}

export interface TarEntry {
  path: string
  type: string
  linkpath?: string
}

export async function listTarEntries (filePath: string): Promise<TarEntry[]> {
  const entries: TarEntry[] = []
  await list({
    file: filePath,
    onEntry: entry => entries.push({
      path: entry.path,
      type: entry.type,
      linkpath: entry.linkpath ?? undefined,
    }),
  })
  return entries
}

export async function readTarEntryContent (filePath: string, entryPath: string): Promise<string> {
  let content: string | undefined
  await list({
    file: filePath,
    onEntry: async entry => {
      if (entry.path === entryPath) {
        content = await entry.text()
      }
    },
  })
  if (content === undefined) {
    throw new Error(`Archive entry not found: ${entryPath}`)
  }
  return content
}

/**
 * Asserts the one thing an archive must never contain: a symlink with entries
 * beneath it. A path cannot be both a symlink and a directory, and tar refuses
 * to extract an archive that claims otherwise — which is what the CLI produced
 * for any pnpm package reached through node_modules.
 */
export function expectNoSymlinkHasChildren (entries: TarEntry[]): void {
  for (const symlink of entries.filter(entry => entry.type === 'SymbolicLink')) {
    const children = entries
      .filter(entry => entry.path.startsWith(`${symlink.path}/`))
      .map(entry => entry.path)

    expect(children, `entries beneath symlink ${symlink.path}`).toEqual([])
  }
}

export const DEFAULT_TEST_TIMEOUT = 180_000
