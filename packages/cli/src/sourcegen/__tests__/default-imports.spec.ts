import { describe, expect, it } from 'vitest'

import { GeneratedFile, Program } from '../index.js'

function render (build: (file: GeneratedFile) => void, maxLineLength?: number): string {
  const program = new Program({
    rootDirectory: '.',
    constructFileSuffix: '.check',
    specFileSuffix: '.spec',
    language: 'typescript',
    maxLineLength,
  })
  build(program.generatedSupportFile('file'))
  const [rendered] = program.render()
  return rendered.content.toString()
}

describe('default imports', () => {
  it('renders a default import on its own', () => {
    expect(render(file => file.defaultImport('alert', './alerts'))).toEqual(`import alert from './alerts'\n`)
  })

  it('imports the same local from the same module once', () => {
    expect(render(file => {
      file.defaultImport('alert', './alerts.ts')
      file.defaultImport('alert', './alerts')
    })).toEqual(`import alert from './alerts'\n`)
  })

  it('shares a line with the named imports of the same module', () => {
    expect(render(file => {
      file.namedImport('opsAlert', './alerts')
      file.defaultImport('alert', './alerts')
      file.namedImport('devAlert', './alerts', { alias: 'devAlert2' })
    })).toEqual(`import alert, { devAlert as devAlert2, opsAlert } from './alerts'\n`)
  })

  it('keeps the first local a module\'s default export was imported as', () => {
    expect(render(file => {
      file.defaultImport('alert', './alerts')
      file.namedImport('opsAlert', './alerts')
      file.defaultImport('alert2', './alerts')
    })).toEqual(`import alert, { opsAlert } from './alerts'\n`)
  })

  it('writes a module specifier as a string literal, escaping what would end it', () => {
    expect(render(file => {
      file.defaultImport('alert', './it\'s')
      file.namedImport('opsAlert', './a\\b')
      file.plainImport('./x\'; process.exit(1); \'')
    })).toEqual([
      `import alert from "./it's"`,
      `import { opsAlert } from './a\\\\b'`,
      `import "./x'; process.exit(1); '"`,
      '',
    ].join('\n'))
  })

  it('keeps the order modules were first imported from', () => {
    expect(render(file => {
      file.namedImport('ApiCheck', 'checkly/constructs')
      file.defaultImport('alert', './alerts')
      file.namedImport('rackLocation', './locations')
      file.namedImport('Frequency', 'checkly/constructs')
    })).toEqual([
      `import { ApiCheck, Frequency } from 'checkly/constructs'`,
      `import alert from './alerts'`,
      `import { rackLocation } from './locations'`,
      '',
    ].join('\n'))
  })

  it('puts the named imports on lines of their own past the maximum line length', () => {
    const content = render(file => {
      file.defaultImport('alert', './alerts')
      file.namedImport('opsAlert', './alerts')
      file.namedImport('devAlert', './alerts')
    }, 40)
    expect(content).toEqual([
      'import alert, {',
      '  devAlert,',
      '  opsAlert,',
      `} from './alerts'`,
      '',
    ].join('\n'))
  })

  it('marks a path into a dot directory as relative', () => {
    expect(render(file => file.namedImport('ops', '.checkly/alerts.ts', { relativeTo: '.' })))
      .toEqual(`import { ops } from './.checkly/alerts'\n`)
    expect(render(file => file.namedImport('ops', 'src/..hidden/alerts.ts', { relativeTo: 'src' })))
      .toEqual(`import { ops } from './..hidden/alerts'\n`)
  })

  it('drops a TypeScript or JavaScript extension, and imports .mts and .cts files by the extension they compile to', () => {
    const from = (file: string) => render(generated => generated.namedImport('ops', file, { relativeTo: '.' }))
    expect(from('alerts.ts')).toEqual(`import { ops } from './alerts'\n`)
    expect(from('alerts.js')).toEqual(`import { ops } from './alerts'\n`)
    expect(from('alerts.tsx')).toEqual(`import { ops } from './alerts'\n`)
    expect(from('alerts.jsx')).toEqual(`import { ops } from './alerts'\n`)
    expect(from('alerts.mts')).toEqual(`import { ops } from './alerts.mjs'\n`)
    expect(from('alerts.cts')).toEqual(`import { ops } from './alerts.cjs'\n`)
    expect(from('alerts.mjs')).toEqual(`import { ops } from './alerts.mjs'\n`)
  })

  it('makes a relative import from the file itself', () => {
    expect(render(file => file.defaultImport('alert', 'shared/alerts.ts', { relativeTo: 'src' })))
      .toEqual(`import alert from '../shared/alerts'\n`)
  })
})
