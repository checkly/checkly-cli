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

  it('makes a relative import from the file itself', () => {
    expect(render(file => file.defaultImport('alert', 'shared/alerts.ts', { relativeTo: 'src' })))
      .toEqual(`import alert from '../shared/alerts'\n`)
  })
})
