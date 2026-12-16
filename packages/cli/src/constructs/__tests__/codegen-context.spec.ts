import { describe, expect, it } from 'vitest'

import { type ConstructDeclaration, Context, pathsUnder } from '../internal/codegen/context.js'
import { expr, GeneratedFile, ident, Output, Program } from '../../sourcegen/index.js'

/** The spelled-out properties a `Context` carries for a rendering of code that already exists (`context.ts`). */

describe('Context.spelledOut', () => {
  it('answers for the exact paths given, and nothing without a set', () => {
    const context = new Context({ spelledOut: new Set(['muted', 'retryStrategy.maxRetries', 'headers[x-a].locked']) })
    expect(context.spelledOut('muted')).toBe(true)
    expect(context.spelledOut('retryStrategy.maxRetries')).toBe(true)
    expect(context.spelledOut('headers[x-a].locked')).toBe(true)
    expect(context.spelledOut('retryStrategy')).toBe(false)
    expect(context.spelledOut('activated')).toBe(false)
    expect(new Context().spelledOut('muted')).toBe(false)
  })

  it('lists the children of a prefix', () => {
    const context = new Context({
      spelledOut: new Set(['retryStrategy', 'retryStrategy.maxRetries', 'retryStrategy.sameRegion', 'muted']),
    })
    expect(context.spelledOutUnder('retryStrategy')).toEqual(['maxRetries', 'sameRegion'])
    expect(context.spelledOutUnder('request')).toEqual([])
    expect(new Context().spelledOutUnder('retryStrategy')).toEqual([])
  })
})

describe('pathsUnder', () => {
  it('takes the first segment under the prefix once, and leaves bracketed element paths alone', () => {
    const paths = new Set([
      'request',
      'request.url',
      'request.basicAuth.username',
      'request.basicAuth.password',
      'request.headers[x-a].locked',
      'request.headers[x.trace].locked',
      'requestTimeout',
    ])
    expect(pathsUnder(paths, 'request')).toEqual(['url', 'basicAuth', 'headers[x-a]', 'headers[x.trace]'])
    expect(pathsUnder(paths, 'request.headers[x.trace]')).toEqual(['locked'])
    expect(pathsUnder(paths, 'request.basicAuth')).toEqual(['username', 'password'])
    expect(pathsUnder(paths, 'retryStrategy')).toEqual([])
  })
})

/** `Context.declareConstruct`: a construct declared under the project's variable, and what it reserves. */
describe('Context.declareConstruct', () => {
  const program = () => new Program({ rootDirectory: '.', constructFileSuffix: '.check', specFileSuffix: '.spec', language: 'typescript' })
  const declaration = (): ConstructDeclaration => ({
    importBase: 'src/checks.ts',
    file: 'src/checks.ts',
    variable: { name: 'api', kind: 'named' },
  })
  const construct = () => expr(ident('ApiCheck'), builder => builder.new(builder => builder.string('api')))
  const render = (file: GeneratedFile) => {
    const output = new Output()
    file.render(output, { scaffolding: false })
    return output.finalize()
  }

  it('gives up its reservation when building the construct fails, so the next construct can take the name', () => {
    const context = new Context()
    const file = program().generatedConstructFile('src/checks.ts')
    context.setDeclaration(declaration())
    context.reserveDeclaredVariable(file.path)
    expect(() => context.declareConstruct(file, () => {
      throw new Error('cannot build')
    })).toThrow('cannot build')
    context.setDeclaration(declaration())
    context.declareConstruct(file, construct)
    expect(render(file)).toContain('export const api = new ApiCheck(\'api\')')
  })

  it('keeps the name reserved ahead of an import another construct in the file makes first', () => {
    const context = new Context()
    const target = program()
    const file = target.generatedConstructFile('src/checks.ts')
    const declared = declaration()
    context.setDeclaration(declared)
    context.reserveDeclaredVariable(file.path)
    // Another construct generated into the file first refers to one bound as `api` elsewhere.
    context.setDeclaration(undefined)
    const other = context.registerAlertChannel(7, { identifier: 'api' }, target.generatedConstructFile('src/alerts.ts'))
    expect(context.importVariable(other, file).value).toBe('api2')
    context.setDeclaration(declared)
    context.declareConstruct(file, construct)
    expect(render(file)).toContain('export const api = new ApiCheck(\'api\')')
  })
})
