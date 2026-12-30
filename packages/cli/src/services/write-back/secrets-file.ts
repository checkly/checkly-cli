import type { TSESTree } from '@typescript-eslint/types'

import { declaresName, parseSource } from './source-file.js'

function exportsName (program: TSESTree.Program, name: string): boolean {
  return program.body.some(statement => statement.type === 'ExportNamedDeclaration' && (
    statement.specifiers.some(({ exported }) => exported.type === 'Identifier' && exported.name === name)
    || declaresName({ ...program, body: [statement] }, name)))
}

/**
 * The project's `secrets.ts` with the secrets of `generated`, a newly
 * generated one, added that it does not export yet. Code from earlier imports
 * uses the others, so they stay, as does whatever else the file holds.
 */
export function mergeSecretsFile (existing: string, generated: string): string {
  const { program } = parseSource('secrets.ts', existing)
  const missing = generated.split('\n').flatMap(line => {
    const name = /^export const (\w+) = /.exec(line)?.[1]
    return name === undefined || exportsName(program, name) ? [] : [{ name, line }]
  })
  if (missing.length === 0) {
    return existing
  }
  const added = missing.map(({ name, line }) => declaresName(program, name) ? `export { ${name} }` : line)
  // The project's own `secret()`, if it has one, is used for the new ones, too.
  const needsImport = !declaresName(program, 'secret') && missing.some(({ name }) => !declaresName(program, name))
  const eol = existing.includes('\r\n') ? '\r\n' : '\n'
  return [
    ...needsImport ? ['import { secret } from \'checkly/util\'', ''] : [],
    existing.trimEnd(),
    ...added.flatMap(line => ['', line]),
    '',
  ].join(eol)
}
