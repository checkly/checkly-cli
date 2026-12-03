import { describe, expect, it } from 'vitest'

import { Program } from '../index.js'

function renderImports (
  imports: Array<{ identifier: string, alias?: string }>,
  maxLineLength?: number,
): string {
  const program = new Program({
    rootDirectory: '.',
    constructFileSuffix: '.check',
    specFileSuffix: '.spec',
    language: 'typescript',
    maxLineLength,
  })
  const file = program.generatedSupportFile('file')
  for (const { identifier, alias } of imports) {
    file.namedImport(identifier, 'checkly/constructs', { alias })
  }
  const [rendered] = program.render()
  return rendered.content.toString()
}

const names = (...identifiers: string[]) => identifiers.map(identifier => ({ identifier }))

describe('named imports', () => {
  it('stays on one line up to 80 characters by default', () => {
    const line = `import { ApiCheck, Diagnostics, RetryStrategyBuilder } from 'checkly/constructs'`
    expect(line.length).toEqual(80)
    expect(renderImports(names('RetryStrategyBuilder', 'ApiCheck', 'Diagnostics'))).toEqual(`${line}\n`)
  })

  it('puts each item on its own line past 80 characters by default', () => {
    const content = renderImports([
      ...names('ApiCheck', 'Frequency', 'RetryStrategyBuilder', 'AlertEscalationBuilder'),
      { identifier: 'Dashboard', alias: 'Board' },
    ])
    expect(content).toEqual([
      'import {',
      '  AlertEscalationBuilder,',
      '  ApiCheck,',
      '  Dashboard as Board,',
      '  Frequency,',
      '  RetryStrategyBuilder,',
      `} from 'checkly/constructs'`,
      '',
    ].join('\n'))
  })

  it('splits a single item that does not fit', () => {
    const content = renderImports(names('ApiCheck'), 20)
    expect(content).toEqual([
      'import {',
      '  ApiCheck,',
      `} from 'checkly/constructs'`,
      '',
    ].join('\n'))
  })

  it('uses the configured maximum line length', () => {
    const imports = names('ApiCheck', 'Frequency')
    const line = `import { ApiCheck, Frequency } from 'checkly/constructs'`
    expect(renderImports(imports, line.length)).toEqual(`${line}\n`)
    expect(renderImports(imports, line.length - 1)).toEqual([
      'import {',
      '  ApiCheck,',
      '  Frequency,',
      `} from 'checkly/constructs'`,
      '',
    ].join('\n'))
  })
})
