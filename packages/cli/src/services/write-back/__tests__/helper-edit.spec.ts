import path from 'node:path'
import { describe, expect, it } from 'vitest'

import { applyEdits, readsBack } from '../apply-edits.js'
import {
  type AssertionBuilderName,
  buildHelperValue,
  type HelperEdit,
  isHelperExpression,
  isReplaceableByHelper,
  isReplaceableReference,
  matchesValue,
  REFERENCE_RECEIVERS,
  renderExpression,
} from '../helper-edit.js'
import { appendImports, resolveImports } from '../imports.js'
import { resolvePath } from '../literal-edit.js'
import { checklyBindings, findConstructOptions, parseSource, usesIdentifier } from '../source-file.js'
import type { ReferenceFriend } from '../references.js'
import { ObjectProperty } from '../../../sourcegen/object.js'
import { valueForCheckGroupFromId } from '../../../constructs/check-group-codegen.js'
import { Context } from '../../../constructs/internal/codegen/index.js'
import {
  array,
  ArrayValue,
  type GeneratedFile,
  ident,
  IdentifierValue,
  NumberValue,
  ObjectValue,
  Output,
  type Value,
} from '../../../sourcegen/index.js'

/**
 * Helper edits (`helper-edit.ts`, `apply-edits.ts`, the import handling in
 * `source-file.ts`): rendering the codegen's expressions in the file's
 * style, deciding which existing nodes may be replaced by one, adding the
 * helper's import, and reading the result back.
 */

const NAMES = new Set(['ApiCheck'])

/** The names an edit added to the file's `checkly/constructs` import, as the result lists them. */
const fromConstructs = (...names: string[]) => names.map(name => ({ name, from: 'checkly/constructs' }))

function apply (file: string, text: string, edits: HelperEdit[], logicalId = 'api') {
  const source = parseSource(file, text)
  return applyEdits(source, findConstructOptions(source, logicalId, NAMES), edits)
}

/** The node at `path` of the options of `new ApiCheck('api', …)` in `text`. */
function nodeAt (file: string, text: string, path: string[]) {
  const source = parseSource(file, text)
  const resolution = resolvePath(findConstructOptions(source, 'api', NAMES), path, { replaceable: () => true, replaceNull: true })
  if (resolution.kind !== 'found') {
    throw new Error(`no node at ${path.join('.')}`)
  }
  return { source, node: resolution.node }
}

const frequency = (value: unknown, extra: { literalAlternative?: unknown } = {}): HelperEdit =>
  ({ path: ['frequency'], value, helper: 'frequency', ...extra })
const retry = (value: unknown): HelperEdit =>
  ({ path: ['retryStrategy'], value, helper: 'retryStrategy', unless: ['doubleCheck'] })
const escalation = (value: unknown): HelperEdit =>
  ({ path: ['alertEscalationPolicy'], value, helper: 'alertEscalation' })
const assertions = (value: unknown, builder: AssertionBuilderName = 'AssertionBuilder'): HelperEdit =>
  ({ path: ['request', 'assertions'], value, helper: 'assertions', builder })
const date = (value: unknown): HelperEdit => ({ path: ['startsAt'], value, helper: 'date' })

const STYLE = { quote: '\'' as const, indentUnit: '  ', lineEnding: '\n' as const }
const LAYOUT = { column: '  ', inline: false, trailingComma: true, locals: new Map<string, string>() }

const TS = `import { ApiCheck } from 'checkly/constructs'

new ApiCheck('api', {
  name: 'API',
  frequency: 10,
  request: {
    url: 'https://example.com',
    method: 'GET',
  },
})
`

describe('buildHelperValue and renderExpression', () => {
  it('keeps a list element of scalars and references on one line where it fits, and one scalar member anywhere', () => {
    const list = array(builder => builder
      .object(b => b.ident('component', 'api').string('status', 'DEGRADED_PERFORMANCE'))
      .object(b => b.expr('component', ident('StatusPageV3Component'), e => e.member(ident('fromId')).call(a => a.string('c-1'))))
      .object(b => b.string('description', 'x'.repeat(60)).number('order', 1))
      .object(b => b.ident('component', 'api').array('tags', a => a.string('t'))))
    expect(renderExpression(list, STYLE, { ...LAYOUT, column: '  ' })).toBe(`[
    { component: api, status: 'DEGRADED_PERFORMANCE' },
    { component: StatusPageV3Component.fromId('c-1') },
    {
      description: '${'x'.repeat(60)}',
      order: 1,
    },
    {
      component: api,
      tags: [
        't',
      ],
    },
  ]`)
  })

  it('renders every kind of helper the way the construct spells it, in the file style', () => {
    const render = (edit: HelperEdit, layout = LAYOUT, style = STYLE) => {
      const { value } = buildHelperValue(edit)
      return renderExpression(value, style, layout)
    }
    expect(render(frequency({ frequency: 0, frequencyOffset: 30 }))).toBe('Frequency.EVERY_30S')
    expect(render(frequency({ frequency: 10, frequencyOffset: 17 }))).toBe('Frequency.EVERY_10M')
    expect(render(frequency({ frequency: 7 }))).toBe('7')
    expect(render(frequency(7))).toBe('7')
    expect(render(frequency({ frequency: 0, frequencyOffset: 15 }))).toBe('new Frequency(0, 15)')
    expect(render(retry(null))).toBe('RetryStrategyBuilder.noRetries()')
    expect(render(date('2026-01-01T00:00:00.000Z'))).toBe('new Date(\'2026-01-01T00:00:00.000Z\')')
    expect(buildHelperValue(date('2026-01-01T00:00:00.000Z')).imports).toEqual([])
    expect(render(retry({ type: 'FIXED', baseBackoffSeconds: 60, maxRetries: 2, maxDurationSeconds: 600, sameRegion: true })))
      .toBe('RetryStrategyBuilder.fixedStrategy({})')
    expect(render(retry({ type: 'LINEAR', baseBackoffSeconds: 10, maxRetries: 3, sameRegion: false, onlyOn: 'NETWORK_ERROR' })))
      .toBe(`RetryStrategyBuilder.linearStrategy({
    baseBackoffSeconds: 10,
    maxRetries: 3,
    sameRegion: false,
    onlyOn: 'NETWORK_ERROR',
  })`)
    expect(render(retry({ type: 'SINGLE_RETRY', baseBackoffSeconds: 5 }), { ...LAYOUT, inline: true }))
      .toBe('RetryStrategyBuilder.singleRetry({ baseBackoffSeconds: 5 })')
    expect(render(escalation({
      escalationType: 'RUN_BASED',
      runBasedEscalation: { failedRunThreshold: 3 },
      reminders: { amount: 2, interval: 10 },
      parallelRunFailureThreshold: { enabled: true, percentage: 20 },
    }), { ...LAYOUT, trailingComma: false }, { ...STYLE, quote: '"', indentUnit: '\t' })).toBe(`AlertEscalationBuilder.runBasedEscalation(3, {
  \tamount: 2,
  \tinterval: 10
  }, {
  \tenabled: true,
  \tpercentage: 20
  })`)
    expect(render(escalation({
      escalationType: 'TIME_BASED',
      timeBasedEscalation: { minutesFailingThreshold: 10 },
      parallelRunFailureThreshold: { enabled: false, percentage: 10 },
    }), { ...LAYOUT, inline: true })).toBe('AlertEscalationBuilder.timeBasedEscalation(10, undefined, { enabled: false, percentage: 10 })')
    expect(render(assertions([
      { source: 'STATUS_CODE', property: '', comparison: 'EQUALS', target: '200', regex: null },
      { source: 'JSON_BODY', property: '$.it\'s', comparison: 'HAS_KEY', target: 'id', regex: null },
    ]), LAYOUT, { ...STYLE, quote: '"', lineEnding: '\r\n' })).toBe(`[\r
    AssertionBuilder.statusCode().equals(200),\r
    AssertionBuilder.jsonBody("$.it's").hasKey("id"),\r
  ]`)
    expect(render(assertions([]))).toBe('[]')
    expect(render(assertions([{ source: 'STATUS_CODE', property: '', comparison: 'LESS_THAN', target: '500', regex: null }], 'UrlAssertionBuilder'),
      { ...LAYOUT, inline: true })).toBe('[UrlAssertionBuilder.statusCode().lessThan(500)]')
  })

  it('names the classes the expression references, under the local name when the file aliases it', () => {
    const { value, imports } = buildHelperValue(frequency({ frequency: 5 }))
    expect(imports).toEqual(['Frequency'])
    expect(renderExpression(value, STYLE, { ...LAYOUT, locals: new Map([['Frequency', 'F']]) })).toBe('F.EVERY_5M')
    expect(buildHelperValue(frequency({ frequency: 7 })).imports).toEqual([])
  })

  it('refuses what the codegen cannot spell, with the innermost reason, and what means unset', () => {
    expect(() => buildHelperValue(assertions([{ source: 'MOOD', comparison: 'EQUALS', target: 'x', property: '', regex: null }])))
      .toThrow('Checkly reported a value this CLI cannot spell: Unsupported assertion source MOOD')
    expect(() => buildHelperValue(retry({ type: 'RANDOM' })))
      .toThrow('Checkly reported a value this CLI cannot spell: Unsupported retry strategy type RANDOM')
    // The builders wrap each failure in another; the innermost message is the useful one.
    expect(() => buildHelperValue(escalation({ escalationType: 'RUN_BASED', reminders: { amount: null } })))
      .toThrow('Checkly reported a value this CLI cannot spell: Number value cannot be null')
    expect(() => buildHelperValue(assertions(null))).toThrow('Checkly has no value for request.assertions; edit the property by hand')
    expect(() => buildHelperValue(frequency({ frequency: null }))).toThrow('Checkly has no value for frequency; edit the property by hand')
    expect(() => buildHelperValue(assertions([], 'NoSuchBuilder' as AssertionBuilderName)))
      .toThrow('NoSuchBuilder is not an assertion builder this tool knows')
    expect(() => buildHelperValue(assertions([null]))).toThrow('Checkly has no value for request.assertions; edit the property by hand')
    expect(() => buildHelperValue(escalation({}))).toThrow('Checkly has no value for alertEscalationPolicy; edit the property by hand')
    expect(() => buildHelperValue(retry({}))).toThrow('Checkly has no value for retryStrategy; edit the property by hand')
    expect(() => buildHelperValue(date(null))).toThrow('Checkly has no value for startsAt; edit the property by hand')
    expect(() => buildHelperValue(date('yesterday'))).toThrow('Checkly has no value for startsAt; edit the property by hand')
    // A numeric assertion its builder cannot write exactly is refused while the value is built.
    const nan = assertions([{ source: 'STATUS_CODE', comparison: 'EQUALS', target: 'abc', property: '', regex: null }])
    expect(() => buildHelperValue(nan)).toThrow(
      'Checkly reported a value this CLI cannot spell: Unsupported assertion: STATUS_CODE EQUALS "abc" '
      + '(AssertionBuilder.statusCode() needs a numeric target)',
    )
  })

  it('builds the assertions of every monitor class with that class\'s own builder', () => {
    const cases: [AssertionBuilderName, Record<string, unknown>, string][] = [
      ['AssertionBuilder', { source: 'STATUS_CODE', comparison: 'EQUALS', target: '200' }, 'AssertionBuilder.statusCode().equals(200)'],
      ['UrlAssertionBuilder', { source: 'STATUS_CODE', comparison: 'LESS_THAN', target: '500' }, 'UrlAssertionBuilder.statusCode().lessThan(500)'],
      ['TcpAssertionBuilder', { source: 'RESPONSE_DATA', comparison: 'CONTAINS', target: 'ok' }, 'TcpAssertionBuilder.responseData().contains(\'ok\')'],
      ['DnsAssertionBuilder', { source: 'RESPONSE_TIME', comparison: 'LESS_THAN', target: '100' }, 'DnsAssertionBuilder.responseTime().lessThan(100)'],
      ['GrpcAssertionBuilder', { source: 'GRPC_STATUS_CODE', comparison: 'EQUALS', target: '0' }, 'GrpcAssertionBuilder.statusCode().equals(0)'],
      ['SslAssertionBuilder', { source: 'TEXT_RESPONSE', comparison: 'CONTAINS', target: 'x' }, 'SslAssertionBuilder.textResponse().contains(\'x\')'],
      ['IcmpAssertionBuilder', { source: 'LATENCY', comparison: 'LESS_THAN', target: '50', property: 'avg' }, 'IcmpAssertionBuilder.latency(\'avg\').lessThan(50)'],
      ['TracerouteAssertionBuilder', { source: 'HOP_COUNT', comparison: 'LESS_THAN', target: '10' }, 'TracerouteAssertionBuilder.hopCount().lessThan(10)'],
    ]
    for (const [builder, assertion, expected] of cases) {
      const { value, imports } = buildHelperValue(assertions([{ property: '', regex: null, ...assertion }], builder))
      expect(imports, builder).toEqual([builder])
      expect(renderExpression(value, STYLE, { ...LAYOUT, inline: true }), builder).toBe(`[${expected}]`)
    }
  })
})

describe('isHelperExpression and matchesValue', () => {
  const locals = new Set(['Frequency', 'RetryStrategyBuilder', 'AssertionBuilder'])
  const expression = (code: string) => {
    const text = `import { ApiCheck } from 'checkly/constructs'\nconst retries = 3\nnew ApiCheck('api', { x: ${code} })\n`
    return nodeAt('a.ts', text, ['x']).node
  }

  it('accepts chains on the helper with literal arguments and refuses the rest', () => {
    expect(isHelperExpression(expression('Frequency.EVERY_5M'), locals)).toBe(true)
    expect(isHelperExpression(expression('new Frequency(0, 30)'), locals)).toBe(true)
    expect(isHelperExpression(expression('RetryStrategyBuilder.fixedStrategy({ maxRetries: 3, onlyOn: [\'NETWORK_ERROR\'] })'), locals)).toBe(true)
    expect(isHelperExpression(expression('AssertionBuilder.jsonBody(\'$.a\').equals(1)'), locals)).toBe(true)
    expect(isHelperExpression(expression('AssertionBuilder.timeBased(1, undefined, { enabled: true })'), locals)).toBe(true)
    expect(isHelperExpression(expression('RetryStrategyBuilder.fixedStrategy({ maxRetries: retries })'), locals)).toBe(false)
    expect(isHelperExpression(expression('Other.EVERY_5M'), locals)).toBe(false)
    expect(isHelperExpression(expression('Frequency[\'EVERY_5M\']'), locals)).toBe(false)
    expect(isHelperExpression(expression('RetryStrategyBuilder.fixedStrategy(...args)'), locals)).toBe(false)
    expect(isHelperExpression(expression('Frequency.EVERY_5M as const'), locals)).toBe(false)
    expect(isHelperExpression(expression('5'), locals)).toBe(false)
    expect(isReplaceableByHelper(expression('5'), locals)).toBe(true)
    expect(isReplaceableByHelper(expression('null'), locals)).toBe(true)
    expect(isReplaceableByHelper(expression('[AssertionBuilder.statusCode().equals(200), { source: \'STATUS_CODE\' }]'), locals)).toBe(true)
    expect(isReplaceableByHelper(expression('[AssertionBuilder.statusCode().equals(200), custom]'), locals)).toBe(false)
    expect(isReplaceableByHelper(expression('[...custom]'), locals)).toBe(false)
    // The codegen spells an assertion it has no builder method for as an object with `regex: null`.
    expect(isReplaceableByHelper(expression('[{ source: \'X\', regex: null }]'), locals)).toBe(true)
    expect(isReplaceableByHelper(expression('[{ source: \'X\', regex: undefined }]'), locals)).toBe(false)
  })

  it('matches a parsed node against the expression it was rendered from', () => {
    const cases: [HelperEdit, string, boolean][] = [
      [frequency({ frequency: 0, frequencyOffset: 30 }), 'Frequency.EVERY_30S', true],
      [frequency({ frequency: 0, frequencyOffset: 30 }), 'Frequency.EVERY_20S', false],
      [frequency({ frequency: 0, frequencyOffset: 15 }), 'new Frequency(0, 15)', true],
      [frequency({ frequency: 7 }), '7', true],
      [retry(null), 'RetryStrategyBuilder.noRetries()', true],
      [retry(null), 'RetryStrategyBuilder.noRetries(1)', false],
      [retry({ type: 'FIXED', maxRetries: 3, sameRegion: false }), 'RetryStrategyBuilder.fixedStrategy({ sameRegion: false, maxRetries: 3 })', true],
      [retry({ type: 'FIXED', maxRetries: 3 }), 'RetryStrategyBuilder.fixedStrategy({ maxRetries: 4 })', false],
      [retry({ type: 'FIXED', maxRetries: 3 }), 'RetryStrategyBuilder.fixedStrategy({ maxRetries: 3, extra: 1 })', false],
      [escalation({ escalationType: 'TIME_BASED', timeBasedEscalation: { minutesFailingThreshold: 10 }, parallelRunFailureThreshold: { enabled: false, percentage: 10 } }),
        'AlertEscalationBuilder.timeBasedEscalation(10, undefined, { enabled: false, percentage: 10 })', true],
      [assertions([{ source: 'STATUS_CODE', property: '', comparison: 'EQUALS', target: '200', regex: null }]),
        '[AssertionBuilder.statusCode().equals(200)]', true],
      [assertions([{ source: 'STATUS_CODE', property: '', comparison: 'EQUALS', target: '200', regex: null }]),
        '[AssertionBuilder.statusCode().equals(-200)]', false],
      [assertions([]), '[]', true],
      [date('2026-01-01T00:00:00.000Z'), 'new Date(\'2026-01-01T00:00:00.000Z\')', true],
      [date('2026-01-01T00:00:00.000Z'), 'new Date(\'2026-01-01T00:00:00Z\')', false],
    ]
    const boundAs = new Map<string, string>()
    for (const [edit, code, expected] of cases) {
      const { value } = buildHelperValue(edit)
      expect(matchesValue(expression(code), value, boundAs), code).toBe(expected)
    }
    const { value } = buildHelperValue(frequency({ frequency: 5 }))
    expect(matchesValue(expression('F.EVERY_5M'), value, new Map([['Frequency', 'F']]))).toBe(true)
    expect(matchesValue(expression('Frequency.EVERY_5M'), value, new Map([['Frequency', 'F']]))).toBe(false)
  })
})

describe('resolveImports and appendImports', () => {
  const plan = (file: string, text: string, names: string[]) => {
    const source = parseSource(file, text)
    const { refused, missing } = resolveImports(source, names)
    const splice = appendImports(source, missing)
    const applied = splice === undefined ? text : text.slice(0, splice.start) + splice.text + text.slice(splice.end)
    return { refused, missing, splice, applied }
  }

  it('reuses an existing binding, aliased or required, and adds nothing', () => {
    const aliased = plan('a.ts', `import { ApiCheck, Frequency as F } from 'checkly/constructs'\n`, ['Frequency'])
    expect(aliased.missing).toEqual([])
    expect(aliased.splice).toBeUndefined()
    const required = plan('a.cjs', `const { ApiCheck, RetryStrategyBuilder: Retry } = require('checkly/constructs')\n`, ['RetryStrategyBuilder'])
    expect(required.missing).toEqual([])
    expect(required.splice).toBeUndefined()
  })

  it('appends to a one-line import, a multi-line one with or without a trailing comma, and a require', () => {
    expect(plan('a.ts', `import { ApiCheck } from 'checkly/constructs'\nnew ApiCheck('api', {})\n`, ['Frequency', 'AssertionBuilder']).applied)
      .toBe(`import { ApiCheck, Frequency, AssertionBuilder } from 'checkly/constructs'\nnew ApiCheck('api', {})\n`)
    expect(plan('a.ts', `import {\n  ApiCheck,\n  CheckGroup,\n} from 'checkly/constructs'\n`, ['Frequency', 'AssertionBuilder']).applied)
      .toBe(`import {\n  ApiCheck,\n  CheckGroup,\n  Frequency,\n  AssertionBuilder,\n} from 'checkly/constructs'\n`)
    expect(plan('a.ts', `import {\r\n\tApiCheck,\r\n\tCheckGroup\r\n} from "checkly/constructs";\r\n`, ['Frequency']).applied)
      .toBe(`import {\r\n\tApiCheck,\r\n\tCheckGroup,\r\n\tFrequency\r\n} from "checkly/constructs";\r\n`)
    expect(plan('a.js', `const { ApiCheck } = require('checkly/constructs')\n`, ['Frequency']).applied)
      .toBe(`const { ApiCheck, Frequency } = require('checkly/constructs')\n`)
    expect(plan('a.js', `const {\n  ApiCheck,\n} = require('checkly/constructs')\n`, ['Frequency']).applied)
      .toBe(`const {\n  ApiCheck,\n  Frequency,\n} = require('checkly/constructs')\n`)
    // A type annotation on the pattern is not part of the list.
    expect(plan('a.cts', `const {\n  ApiCheck\n}: Pick<typeof C, 'a,b'> = require('checkly/constructs')\n`, ['Frequency']).applied)
      .toBe(`const {\n  ApiCheck,\n  Frequency\n}: Pick<typeof C, 'a,b'> = require('checkly/constructs')\n`)
    // The first value import of the module is extended, not a type-only one.
    expect(plan('a.ts', `import type { CheckProps } from 'checkly/constructs'\nimport { ApiCheck } from 'checkly/constructs'\n`, ['Frequency']).applied)
      .toBe(`import type { CheckProps } from 'checkly/constructs'\nimport { ApiCheck, Frequency } from 'checkly/constructs'\n`)
  })

  it('keeps a comment behind the last specifier with it, and reads the layout from the braces', () => {
    expect(plan('a.ts', `import {\n  ApiCheck, // main\n} from 'checkly/constructs'\n`, ['Frequency']).applied)
      .toBe(`import {\n  ApiCheck, // main\n  Frequency,\n} from 'checkly/constructs'\n`)
    expect(plan('a.ts', `import {\n  ApiCheck // main\n} from 'checkly/constructs'\n`, ['Frequency']).applied)
      .toBe(`import {\n  ApiCheck, // main\n  Frequency\n} from 'checkly/constructs'\n`)
    expect(plan('a.ts', `import {\n  ApiCheck /* a\n  b */\n} from 'checkly/constructs'\n`, ['Frequency']).applied)
      .toBe(`import {\n  ApiCheck,\n  Frequency /* a\n  b */\n} from 'checkly/constructs'\n`)
    expect(plan('a.ts', `import Default, /* { */ { ApiCheck /* } */ } from 'checkly/constructs'\n`, ['Frequency']).applied)
      .toBe(`import Default, /* { */ { ApiCheck, Frequency /* } */ } from 'checkly/constructs'\n`)
    expect(plan('a.ts', `import { ApiCheck }\n  from 'checkly/constructs'\n`, ['Frequency']).applied)
      .toBe(`import { ApiCheck, Frequency }\n  from 'checkly/constructs'\n`)
  })

  it('refuses a name the file already uses, and a file with no checkly/constructs declaration to extend', () => {
    const clash = plan('a.ts', `import { ApiCheck } from 'checkly/constructs'\nimport { Frequency } from './mine.js'\n`, ['Frequency', 'AssertionBuilder'])
    expect(clash.refused.get('Frequency')).toBe('Frequency is already used for something else in this file')
    expect(clash.missing).toEqual(['AssertionBuilder'])
    expect(clash.applied).toContain(`import { ApiCheck, AssertionBuilder } from 'checkly/constructs'`)
    const typed = plan('a.ts', `import { ApiCheck } from 'checkly/constructs'\ntype Frequency = number\n`, ['Frequency'])
    expect(typed.refused.get('Frequency')).toBe('Frequency is already used for something else in this file')
    const typeOnly = plan('a.ts', `import { ApiCheck } from 'checkly/constructs'\nimport type { Frequency } from 'checkly/constructs'\n`, ['Frequency'])
    expect(typeOnly.refused.get('Frequency')).toBe('Frequency is already used for something else in this file')
    const deep = plan('a.ts', `import { ApiCheck } from 'checkly/constructs/api-check.js'\n`, ['Frequency'])
    expect(deep.refused.get('Frequency')).toBe('add `import { Frequency } from \'checkly/constructs\'` by hand')
    expect(deep.splice).toBeUndefined()
  })

  it('does not take a member or property name for a use of the identifier', () => {
    const program = parseSource('a.ts', `const x = { Frequency: 1 }\nx.Frequency\nclass C { Frequency = 2 }\n`).program
    expect(usesIdentifier(program, 'Frequency')).toBe(false)
    expect(usesIdentifier(parseSource('a.ts', `x[Frequency]\n`).program, 'Frequency')).toBe(true)
    expect(usesIdentifier(parseSource('a.ts', `let v: Frequency\n`).program, 'Frequency')).toBe(true)
    expect(usesIdentifier(parseSource('a.js', `const { Frequency } = x\n`).program, 'Frequency')).toBe(true)
  })

  it('binds nothing through a type-only import', () => {
    const program = parseSource('a.ts', `import type { ApiCheck } from 'checkly/constructs'\nimport { type Frequency, CheckGroup } from 'checkly/constructs'\n`).program
    expect(checklyBindings(program, new Set(['ApiCheck', 'Frequency', 'CheckGroup']))).toEqual(new Set(['CheckGroup']))
  })
})

describe('applyEdits with helper edits', () => {
  it('replaces a literal with the helper form, adds the import, and reads back', () => {
    const result = apply('a.ts', TS, [frequency({ frequency: 0, frequencyOffset: 30 })])
    expect(result.skipped).toEqual([])
    expect(result.imports).toEqual(fromConstructs('Frequency'))
    expect(result.applied).toMatchObject([
      { path: ['frequency'], value: { frequency: 0, frequencyOffset: 30 }, previous: '10', rendered: 'Frequency.EVERY_30S', form: 'helper' },
    ])
    expect(result.applied[0].expression?.locals).toEqual(new Map([['Frequency', 'Frequency']]))
    expect(result.text).toBe(TS.replace(`import { ApiCheck }`, `import { ApiCheck, Frequency }`).replace('frequency: 10', 'frequency: Frequency.EVERY_30S'))
    const { source, node } = nodeAt('a.ts', result.text, ['frequency'])
    const { value } = buildHelperValue(frequency({ frequency: 0, frequencyOffset: 30 }))
    expect(matchesValue(node, value, new Map())).toBe(true)
    expect(checklyBindings(source.program, new Set(['Frequency']))).toEqual(new Set(['Frequency']))
  })

  it('keeps a number a number when the edit offers a literal alternative, without an import', () => {
    const result = apply('a.ts', TS, [frequency({ frequency: 5, frequencyOffset: 12 }, { literalAlternative: 5 })])
    expect(result.applied).toEqual([
      { path: ['frequency'], value: { frequency: 5, frequencyOffset: 12 }, previous: '10', rendered: '5', form: 'literal', expected: 5 },
    ])
    expect(result.imports).toEqual([])
    expect(result.text).not.toContain('Frequency')
    // The alternative is not used where the code spells the helper.
    const helper = TS.replace('frequency: 10', 'frequency: Frequency.EVERY_10M').replace('{ ApiCheck }', '{ ApiCheck, Frequency }')
    const replaced = apply('a.ts', helper, [frequency({ frequency: 5 }, { literalAlternative: 5 })])
    expect(replaced.applied[0]).toMatchObject({ previous: 'Frequency.EVERY_10M', rendered: 'Frequency.EVERY_5M', form: 'helper' })
    expect(replaced.imports).toEqual([])
  })

  it('inserts a missing property in the helper form and renders nested objects at the member column', () => {
    const result = apply('a.ts', TS, [
      retry({ type: 'FIXED', maxRetries: 3, sameRegion: false }),
      assertions([{ source: 'STATUS_CODE', property: '', comparison: 'EQUALS', target: '200', regex: null }]),
    ])
    expect(result.skipped).toEqual([])
    expect(result.imports).toEqual(fromConstructs('RetryStrategyBuilder', 'AssertionBuilder'))
    expect(result.text).toBe(`import { ApiCheck, RetryStrategyBuilder, AssertionBuilder } from 'checkly/constructs'

new ApiCheck('api', {
  name: 'API',
  frequency: 10,
  request: {
    url: 'https://example.com',
    method: 'GET',
    assertions: [
      AssertionBuilder.statusCode().equals(200),
    ],
  },
  retryStrategy: RetryStrategyBuilder.fixedStrategy({
    maxRetries: 3,
    sameRegion: false,
  }),
})
`)
  })

  it('replaces an existing helper expression, following its one-line layout, and the aliased name', () => {
    const text = `import { ApiCheck, RetryStrategyBuilder as Retry } from 'checkly/constructs'
new ApiCheck('api', { retryStrategy: Retry.linearStrategy({ maxRetries: 2 }) })
`
    const result = apply('a.ts', text, [retry({ type: 'EXPONENTIAL', baseBackoffSeconds: 5 })])
    expect(result.applied[0]).toMatchObject({ previous: 'Retry.linearStrategy({ maxRetries: 2 })', rendered: 'Retry.exponentialStrategy({ baseBackoffSeconds: 5 })' })
    expect(result.applied[0].expression?.locals).toEqual(new Map([['RetryStrategyBuilder', 'Retry']]))
    expect(result.imports).toEqual([])
    expect(result.text).toContain(`{ retryStrategy: Retry.exponentialStrategy({ baseBackoffSeconds: 5 }) }`)
  })

  it('keeps the form of the objects in a replaced expression, and puts short ones in new text on one line', () => {
    const expanded = `import { ApiCheck, RetryStrategyBuilder } from 'checkly/constructs'
new ApiCheck('api', {
  retryStrategy: RetryStrategyBuilder.fixedStrategy({
    maxRetries: 2,
    sameRegion: false,
  }),
})
`
    expect(apply('a.ts', expanded, [retry({ type: 'FIXED', maxRetries: 3 })]).text)
      .toContain(`fixedStrategy({\n    maxRetries: 3,\n  })`)
    const inline = expanded.replace('({\n    maxRetries: 2,\n    sameRegion: false,\n  })', '({ maxRetries: 2 })')
    expect(apply('a.ts', inline, [retry({ type: 'FIXED', maxRetries: 3, sameRegion: false })]).text)
      .toContain('fixedStrategy({ maxRetries: 3, sameRegion: false })')
    // A property the code lacks has no form to copy.
    const none = `import { ApiCheck, RetryStrategyBuilder } from 'checkly/constructs'\nnew ApiCheck('api', {\n  name: 'API',\n})\n`
    expect(apply('a.ts', none, [retry({ type: 'FIXED', maxRetries: 3 })]).text)
      .toContain('  retryStrategy: RetryStrategyBuilder.fixedStrategy({ maxRetries: 3 }),\n')
  })

  it('keeps the trailing-comma habit of the lists inside a replaced expression, or of the options', () => {
    const withComma = `import { ApiCheck, RetryStrategyBuilder } from 'checkly/constructs'
new ApiCheck('api', {
  retryStrategy: RetryStrategyBuilder.fixedStrategy({
    maxRetries: 2,
  }),
})
`
    expect(apply('a.ts', withComma, [retry({ type: 'FIXED', maxRetries: 3, sameRegion: false })]).text)
      .toContain(`fixedStrategy({\n    maxRetries: 3,\n    sameRegion: false,\n  })`)
    const without = withComma.replace('maxRetries: 2,\n', 'maxRetries: 2\n')
    expect(apply('a.ts', without, [retry({ type: 'FIXED', maxRetries: 3, sameRegion: false })]).text)
      .toContain(`fixedStrategy({\n    maxRetries: 3,\n    sameRegion: false\n  })`)
    // A null, or a bare constant, holds no list: the object holding it decides.
    const bare = `import { ApiCheck, RetryStrategyBuilder } from 'checkly/constructs'
new ApiCheck('api', {
  retryStrategy: null
})
`
    expect(apply('a.ts', bare, [retry({ type: 'FIXED', maxRetries: 3, sameRegion: false })]).text)
      .toContain(`retryStrategy: RetryStrategyBuilder.fixedStrategy({\n    maxRetries: 3,\n    sameRegion: false\n  })\n`)
    const oneLine = `import { ApiCheck, RetryStrategyBuilder } from 'checkly/constructs'\nnew ApiCheck('api', { retryStrategy: null })\n`
    expect(apply('a.ts', oneLine, [retry({ type: 'FIXED', maxRetries: 3 })]).text)
      .toContain(`{ retryStrategy: RetryStrategyBuilder.fixedStrategy({ maxRetries: 3 }) }`)
  })

  it('keeps the options a replaced retry strategy spells out, as a builder call or a plain object', () => {
    const call = `import { ApiCheck, RetryStrategyBuilder } from 'checkly/constructs'
new ApiCheck('api', { retryStrategy: RetryStrategyBuilder.linearStrategy({ baseBackoffSeconds: 12, maxRetries: 2 }) })
`
    const strategy = { type: 'LINEAR', baseBackoffSeconds: 60, maxRetries: 2, maxDurationSeconds: 600, sameRegion: true }
    expect(apply('a.ts', call, [retry(strategy)]).text)
      .toContain('RetryStrategyBuilder.linearStrategy({ baseBackoffSeconds: 60, maxRetries: 2 })')
    // A strategy written as an object is replaced by the builder call, and
    // the options it names come along even at their defaults.
    const object = `import { ApiCheck, RetryStrategyBuilder } from 'checkly/constructs'
new ApiCheck('api', { retryStrategy: { type: 'FIXED', baseBackoffSeconds: 12, sameRegion: true } })
`
    expect(apply('a.ts', object, [retry(strategy)]).text)
      .toContain('RetryStrategyBuilder.linearStrategy({ baseBackoffSeconds: 60, sameRegion: true })')
  })

  it('skips what it must not touch, with the reason', () => {
    const text = `import { ApiCheck, Frequency } from 'checkly/constructs'
import { RetryStrategyBuilder } from './mine.js'
const retries = 3
new ApiCheck('api', {
  frequency: Frequency.EVERY_5M as const,
  retryStrategy: { type: 'FIXED', maxRetries: 3 },
  doubleCheck: true,
  request: { assertions: custom },
})
`
    const result = apply('a.ts', text, [
      frequency({ frequency: 10 }),
      retry({ type: 'FIXED', maxRetries: 2 }),
      assertions([]),
      escalation({ escalationType: 'RUN_BASED', runBasedEscalation: { failedRunThreshold: 2 } }),
    ])
    expect(result.applied.map(edit => edit.path.join('.'))).toEqual(['alertEscalationPolicy'])
    expect(result.skipped.map(edit => [edit.path.join('.'), edit.reason])).toEqual([
      ['frequency', 'frequency is a TypeScript expression, not a literal or a Frequency expression'],
      ['retryStrategy', 'doubleCheck is set in the code; replace it with retryStrategy by hand'],
      ['request.assertions', 'request.assertions is the variable custom, not a literal or a AssertionBuilder expression'],
    ])
    expect(result.imports).toEqual(fromConstructs('AlertEscalationBuilder'))
    // A helper whose class the file binds to something else is refused, and its import is not added.
    const clash = apply('a.ts', text.replace('doubleCheck: true,\n', ''), [retry({ type: 'FIXED', maxRetries: 2 })])
    expect(clash.applied).toEqual([])
    expect(clash.skipped).toEqual([{ ...retry({ type: 'FIXED', maxRetries: 2 }), reason: 'RetryStrategyBuilder is already used for something else in this file' }])
    expect(clash.text).toBe(text.replace('doubleCheck: true,\n', ''))
  })

  it('neither applies nor skips an edit whose text the code already holds', () => {
    const text = TS.replace('frequency: 10', 'frequency: Frequency.EVERY_10M').replace('{ ApiCheck }', '{ ApiCheck, Frequency }')
    const result = apply('a.ts', text, [frequency({ frequency: 10 }), { path: ['name'], value: 'API' }])
    expect(result.applied).toEqual([])
    expect(result.skipped).toEqual([])
    expect(result.text).toBe(text)
  })

  it('reports a rejected sibling insertion and a refused import without leaving a dangling import', () => {
    const text = `import { ApiCheck } from 'checkly/constructs'\nimport { Frequency } from './mine.js'\nnew ApiCheck('api', { name: 'x' })\n`
    const result = apply('a.ts', text, [frequency({ frequency: 5 }), retry(null)])
    expect(result.applied.map(edit => edit.rendered)).toEqual(['RetryStrategyBuilder.noRetries()'])
    expect(result.skipped.map(edit => edit.reason)).toEqual(['Frequency is already used for something else in this file'])
    expect(result.imports).toEqual(fromConstructs('RetryStrategyBuilder'))
    expect(result.text).toBe(`import { ApiCheck, RetryStrategyBuilder } from 'checkly/constructs'\nimport { Frequency } from './mine.js'\nnew ApiCheck('api', { name: 'x', retryStrategy: RetryStrategyBuilder.noRetries() })\n`)
  })

  it('writes and reads back an assertion the codegen spells as an object holding null', () => {
    const value = [{ source: 'GRPC_HEALTHCHECK_STATUS', comparison: 'EQUALS', target: '99', property: '', regex: null }]
    const result = apply('a.ts', TS, [assertions(value, 'GrpcAssertionBuilder')])
    expect(result.skipped).toEqual([])
    expect(result.text).toContain(`    assertions: [
      {
        source: 'GRPC_HEALTHCHECK_STATUS',
        comparison: 'EQUALS',
        target: '99',
        property: '',
        regex: null,
      },
    ],
`)
    // The builder is not referenced, so it is not imported either.
    expect(result.imports).toEqual([])
    expect(result.text).not.toContain('GrpcAssertionBuilder')
    const reparsed = findConstructOptions(parseSource('a.ts', result.text), 'api', NAMES)
    expect(readsBack(reparsed, result.applied[0], result.text)).toBe(true)
    // And the same object is replaceable on a later run.
    expect(apply('a.ts', result.text, [assertions([], 'GrpcAssertionBuilder')]).applied[0]?.rendered).toBe('[]')
  })

  it('refuses an edit beside a spread, and replaces assertions spelled with another builder', () => {
    const spread = `import { ApiCheck } from 'checkly/constructs'\nconst base = {}\nnew ApiCheck('api', { ...base, retryStrategy: null })\n`
    expect(() => apply('a.ts', spread, [retry(null)])).toThrow('its options spread another object')
    const nested = `import { ApiCheck } from 'checkly/constructs'\nconst base = {}\nnew ApiCheck('api', { request: { ...base, assertions: [] } })\n`
    const withUnless: HelperEdit = { ...assertions([]), unless: ['x'] }
    expect(apply('a.ts', nested, [withUnless]).skipped[0]?.reason).toBe('a spread is set in the code; replace it with request.assertions by hand')
    const other = `import { ApiCheck, UrlAssertionBuilder } from 'checkly/constructs'
new ApiCheck('api', { request: { assertions: [UrlAssertionBuilder.statusCode().equals(200)] } })
`
    const result = apply('a.ts', other, [assertions([{ source: 'STATUS_CODE', comparison: 'EQUALS', target: '201', property: '', regex: null }])])
    expect(result.applied[0]?.rendered).toBe('[AssertionBuilder.statusCode().equals(201)]')
    expect(result.imports).toEqual(fromConstructs('AssertionBuilder'))
  })

  it('treats an expression the code already holds in another spelling as nothing to do', () => {
    const text = `import { ApiCheck, RetryStrategyBuilder } from 'checkly/constructs'
new ApiCheck('api', { retryStrategy: RetryStrategyBuilder.fixedStrategy({ sameRegion: false, maxRetries: 3 }) })
`
    const result = apply('a.ts', text, [retry({ type: 'FIXED', maxRetries: 3, sameRegion: false })])
    expect(result.applied).toEqual([])
    expect(result.skipped).toEqual([])
    expect(result.text).toBe(text)
  })

  it('keeps the member order sourcegen prints, and its layout where no object is kept on one line', () => {
    // sourcegen prints with two spaces, LF, single quotes and a trailing comma on every block member.
    const edits: HelperEdit[] = [
      retry({ type: 'LINEAR', baseBackoffSeconds: 10, maxRetries: 3, sameRegion: false, onlyOn: 'NETWORK_ERROR' }),
      escalation({ escalationType: 'RUN_BASED', runBasedEscalation: { failedRunThreshold: 3 }, reminders: { amount: 2, interval: 10 } }),
      assertions([{ source: 'JSON_BODY', property: '$.a', comparison: 'EQUALS', target: 'x', regex: null }]),
      frequency({ frequency: 0, frequencyOffset: 15 }),
    ]
    for (const edit of edits) {
      const { value } = buildHelperValue(edit)
      const output = new Output()
      value.render(output)
      expect(renderExpression(value, STYLE, { column: '', inline: false, trailingComma: true, locals: new Map() }))
        .toBe(output.finalize().trimEnd())
    }
  })

  it('writes a date over a Date expression or a string, without an import, and not over a variable', () => {
    const text = `import { ApiCheck } from 'checkly/constructs'
const when = new Date()
new ApiCheck('api', {
  startsAt: new Date('2026-01-01T00:00:00Z'),
  endsAt: '2026-01-02T00:00:00.000Z',
  repeatEndsAt: when,
})
`
    const result = apply('a.ts', text, [
      date('2026-01-01T00:00:00.000Z'),
      { path: ['endsAt'], value: '2026-01-03T00:00:00.000Z', helper: 'date' },
      { path: ['repeatEndsAt'], value: '2026-01-04T00:00:00.000Z', helper: 'date' },
      { path: ['name'], value: '2026-01-05T00:00:00.000Z', helper: 'date' },
    ])
    expect(result.applied.map(edit => [edit.path.join('.'), edit.rendered])).toEqual([
      ['startsAt', 'new Date(\'2026-01-01T00:00:00.000Z\')'],
      ['endsAt', 'new Date(\'2026-01-03T00:00:00.000Z\')'],
      ['name', 'new Date(\'2026-01-05T00:00:00.000Z\')'],
    ])
    expect(result.skipped.map(edit => [edit.path.join('.'), edit.reason])).toEqual([
      ['repeatEndsAt', 'repeatEndsAt is the variable when, not a literal or a Date expression'],
    ])
    expect(result.imports).toEqual([])
    expect(result.text).toContain('  startsAt: new Date(\'2026-01-01T00:00:00.000Z\'),\n  endsAt: new Date(\'2026-01-03T00:00:00.000Z\'),')
    const reparsed = findConstructOptions(parseSource('a.ts', result.text), 'api', NAMES)
    expect(result.applied.every(edit => readsBack(reparsed, edit, result.text))).toBe(true)
    // A file that binds `Date` to something of its own does not hold the global.
    const shadowed = apply('a.ts', text.replace('const when = new Date()', 'import { Date } from \'./dates.js\''), [
      date('2026-01-01T00:00:00.000Z'),
    ])
    expect(shadowed.applied).toEqual([])
    expect(shadowed.skipped.map(edit => edit.reason)).toEqual(['Date is bound to something else in this file'])
  })

  it('works through acorn for JavaScript files with a require', () => {
    const text = `const { ApiCheck } = require('checkly/constructs')\nnew ApiCheck('api', { frequency: 10 })\n`
    const result = apply('a.js', text, [frequency({ frequency: 0, frequencyOffset: 20 })])
    expect(result.text).toBe(`const { ApiCheck, Frequency } = require('checkly/constructs')\nnew ApiCheck('api', { frequency: Frequency.EVERY_20S })\n`)
  })
})

describe('reference edits', () => {
  const ROOT = path.resolve('/project')
  const FILE = path.join(ROOT, 'src', 'api.check.ts')
  const GROUPS = path.join(ROOT, 'src', 'groups.ts')
  const SOURCE = `import { ApiCheck } from 'checkly/constructs'

new ApiCheck('api', {
  name: 'API',
  group: null,
})
`

  const friend = (exportName: string, filePath = GROUPS, logicalId = 'backend'): ReferenceFriend =>
    ({ type: 'check-group', logicalId, filePath, exportName, className: 'CheckGroupV2' })

  /**
   * A `group` reference edit built the way the check codegen spells a group:
   * the friend registered under the id, or else `CheckGroupV2.fromId(…)`
   * with the name Checkly knows the group by as a trailing comment.
   */
  function group (id: number, friends: Record<number, ReferenceFriend> = {}): HelperEdit {
    const context = new Context({ referencedNames: { 'check-group': { [id]: 'Backend' } } })
    for (const [physicalId, registered] of Object.entries(friends)) {
      context.registerFriendCheckGroup(Number(physicalId), registered)
    }
    const build = (genfile: GeneratedFile, context: Context, value: unknown) => {
      try {
        return context.importFriendVariable(context.lookupFriendCheckGroup(value as number), genfile)
      } catch {
        return valueForCheckGroupFromId(genfile, value as number, context.referencedName('check-group', value as number))
      }
    }
    return { path: ['group'], value: id, helper: 'reference', reference: { context, friends: Object.values(friends), build } }
  }

  const applyTo = (text: string, edits: HelperEdit[], file = FILE) => {
    const source = parseSource(file, text)
    return applyEdits(source, findConstructOptions(source, 'api', NAMES), edits)
  }

  it('imports a construct another file exports, on a line of its own, and reads back', () => {
    const result = applyTo(SOURCE, [group(42, { 42: friend('backendGroup') })])
    expect(result.skipped).toEqual([])
    expect(result.imports).toEqual([{ name: 'backendGroup', from: './groups' }])
    expect(result.text).toBe(SOURCE
      .replace('\'checkly/constructs\'\n', '\'checkly/constructs\'\nimport { backendGroup } from \'./groups\'\n')
      .replace('group: null', 'group: backendGroup'))
    const reparsed = findConstructOptions(parseSource(FILE, result.text), 'api', NAMES)
    expect(result.applied.every(edit => readsBack(reparsed, edit, result.text))).toBe(true)
  })

  it('imports a construct its file exports as the default with a default import, and reads back', () => {
    const backend = { ...friend('default'), local: 'backendGroup' }
    const result = applyTo(SOURCE, [group(42, { 42: backend })])
    expect(result.skipped).toEqual([])
    expect(result.imports).toEqual([{ name: 'default as backendGroup', from: './groups' }])
    expect(result.text).toBe(SOURCE
      .replace('\'checkly/constructs\'\n', '\'checkly/constructs\'\nimport backendGroup from \'./groups\'\n')
      .replace('group: null', 'group: backendGroup'))
    const reparsed = findConstructOptions(parseSource(FILE, result.text), 'api', NAMES)
    expect(result.applied.every(edit => readsBack(reparsed, edit, result.text))).toBe(true)
    // The default import now holds the construct, so the code needs no edit.
    expect(applyTo(result.text, [group(42, { 42: backend })]).applied).toEqual([])
  })

  it('skips an edit that binds a default export under another local than an edit written before it', () => {
    const SERVICES = path.join(ROOT, 'src', 'services.ts')
    const backend = { ...friend('default'), local: 'group' }
    const named = friend('group', SERVICES, 'named')
    // In this edit's context the default export of ./groups has to give way
    // to the named export `group` of ./services, and is bound as `group2`.
    const both = new Context()
    both.registerFriendCheckGroup(2, named)
    both.registerFriendCheckGroup(1, backend)
    const list = (genfile: GeneratedFile, context: Context, value: unknown) => new ArrayValue((value as number[])
      .map(id => context.importFriendVariable(context.lookupFriendCheckGroup(id), genfile)))
    const first: HelperEdit = {
      path: ['group'], value: [2, 1], helper: 'reference', reference: { context: both, friends: [named, backend], build: list },
    }
    // In this one's, it keeps its own local, `group`.
    const alone = new Context()
    alone.registerFriendCheckGroup(1, backend)
    const second: HelperEdit = {
      path: ['parent'], value: [1], helper: 'reference', reference: { context: alone, friends: [backend], build: list },
    }
    const result = applyTo(SOURCE, [first, second])
    expect(result.applied.map(edit => [edit.path.join('.'), edit.rendered.replace(/\s+/g, '')]))
      .toEqual([['group', '[group,group2,]']])
    expect(result.skipped.map(skipped => [skipped.path.join('.'), skipped.reason])).toEqual([[
      'parent', 'another edit imports the default export of \'./groups\' as group2; edit this reference by hand',
    ]])
    expect(result.text).toContain('import group2 from \'./groups\'\n')
    expect(result.text).toContain('import { group } from \'./services\'\n')
  })

  it('binds the default export of a module once, to the local asked for first', () => {
    const build = (genfile: GeneratedFile) => new ArrayValue([
      ident(genfile.defaultImport('backendGroup', GROUPS)),
      ident(genfile.defaultImport('other', GROUPS)),
    ])
    const built = buildHelperValue({
      path: ['group'], value: 42, helper: 'reference', reference: { context: new Context(), friends: [], build },
    })
    expect(built.modules).toEqual([{ name: 'default', alias: 'backendGroup', from: GROUPS }])
    expect((built.value as ArrayValue).value.map(member => (member as IdentifierValue).value))
      .toEqual(['backendGroup', 'backendGroup'])
  })

  it('uses the name the file imports the construct by, and imports nothing', () => {
    const text = SOURCE.replace('\'checkly/constructs\'\n', '\'checkly/constructs\'\nimport { backendGroup as backend } from \'./groups.js\'\n')
    const result = applyTo(text, [group(42, { 42: friend('backendGroup') })])
    expect(result.imports).toEqual([])
    expect(result.applied).toMatchObject([{ previous: 'null', rendered: 'backend', form: 'helper' }])
    // Already holding the construct, the code needs no edit at all.
    expect(applyTo(result.text, [group(42, { 42: friend('backendGroup') })]).applied).toEqual([])
  })

  it('refers to a construct of the edited file by its variable there', () => {
    const text = SOURCE.replace('\nnew ApiCheck', '\nconst backend = makeGroup()\n\nnew ApiCheck')
    const result = applyTo(text, [group(42, { 42: friend('backend', FILE) })])
    expect(result.imports).toEqual([])
    expect(result.text).toContain('group: backend,')
  })

  it('writes a resource the project does not declare as fromId, without the comment naming it', () => {
    const result = applyTo(SOURCE, [group(7)])
    expect(result.imports).toEqual(fromConstructs('CheckGroupV2'))
    expect(result.text).toContain('import { ApiCheck, CheckGroupV2 } from \'checkly/constructs\'')
    expect(result.text).toContain('  group: CheckGroupV2.fromId(7),\n')
    const reparsed = findConstructOptions(parseSource(FILE, result.text), 'api', NAMES)
    expect(readsBack(reparsed, result.applied[0], result.text)).toBe(true)
  })

  it('names two constructs of one export name apart, importing the second under the codegen\'s alias', () => {
    const SERVICES = path.join(ROOT, 'src', 'services.ts')
    const context = new Context()
    const backend = friend('main')
    const frontend = { ...friend('main', SERVICES, 'frontend') }
    context.registerFriendCheckGroup(1, backend)
    context.registerFriendCheckGroup(2, frontend)
    const build = (genfile: GeneratedFile, context: Context, value: unknown) => new ArrayValue((value as number[])
      .map(id => context.importFriendVariable(context.lookupFriendCheckGroup(id), genfile)))
    const result = applyTo(SOURCE, [{
      path: ['group'], value: [1, 2], helper: 'reference', reference: { context, friends: [backend, frontend], build },
    }])
    expect(result.skipped).toEqual([])
    expect(result.imports).toEqual([{ name: 'main', from: './groups' }, { name: 'main as main2', from: './services' }])
    expect(result.text).toBe(`import { ApiCheck } from 'checkly/constructs'
import { main } from './groups'
import { main as main2 } from './services'

new ApiCheck('api', {
  name: 'API',
  group: [
    main,
    main2,
  ],
})
`)
  })

  it('takes a shorthand member for its identifier, and for nothing else', () => {
    const text = SOURCE.replace('{ ApiCheck }', '{ ApiCheck, CheckGroupV2 }')
      .replace('\nnew ApiCheck', '\nconst backend = new CheckGroupV2(\'backend\', {})\n\nnew ApiCheck')
      .replace('group: null', 'group: { backend }')
    const objectOf = (value: Value) => {
      const context = new Context()
      const build = () => new ObjectValue([new ObjectProperty('backend', value)])
      return { path: ['group'], value: null, helper: 'reference' as const, reference: { context, friends: [], build } }
    }
    // The code already holds `{ backend: backend }`, spelled short.
    const same = applyTo(text, [objectOf(new IdentifierValue('backend'))])
    expect(same.skipped).toEqual([])
    expect(same.applied).toEqual([])
    // A shorthand never holds a literal.
    const other = applyTo(text, [objectOf(new NumberValue(1))])
    expect(other.applied).toMatchObject([{ previous: '{ backend }', rendered: '{ backend: 1 }' }])
  })

  it('leaves out an edit needing an import that would land inside the options, and plans the rest without it', () => {
    const text = [
      'import { ApiCheck } from \'checkly/constructs\'; new ApiCheck(\'api\', { group: [',
      '  null,',
      '], name: \'API\' })',
      '',
    ].join('\n')
    const result = applyTo(text, [
      group(42, { 42: friend('backendGroup') }),
      { path: ['name'], value: 'API v2' },
    ] as HelperEdit[])
    expect(result.skipped.map(edit => [edit.path.join('.'), edit.reason])).toEqual([['group', 'overlaps another edit']])
    expect(result.imports).toEqual([])
    expect(result.text).toBe(text.replace('\'API\'', '\'API v2\''))
  })

  it('skips the edit with the reason when the import cannot be added', () => {
    const barrel = SOURCE.replace('\'checkly/constructs\'\n', '\'checkly/constructs\'\nimport { backendGroup } from \'./index\'\n')
    expect(applyTo(barrel, [group(42, { 42: friend('backendGroup') })]).skipped.map(edit => edit.reason)).toEqual([
      'backendGroup is imported from \'./index\' in this file; import CheckGroupV2 \'backend\' from \'./groups\' by hand',
    ])
    const clash = SOURCE.replace('\nnew ApiCheck', '\nconst backendGroup = 1\nnew ApiCheck')
    expect(applyTo(clash, [group(42, { 42: friend('backendGroup') })]).skipped.map(edit => edit.reason)).toEqual([
      'backendGroup is already used for something else in this file',
    ])
  })

  it('imports in a CommonJS file with a require after the last one', () => {
    const file = path.join(ROOT, 'src', 'api.check.js')
    const text = `const { ApiCheck } = require('checkly/constructs')\nnew ApiCheck('api', { group: null })\n`
    const result = applyTo(text, [group(42, { 42: friend('backendGroup') })], file)
    expect(result.text).toBe(
      `const { ApiCheck } = require('checkly/constructs')\nconst { backendGroup } = require('./groups')\n`
      + `new ApiCheck('api', { group: backendGroup })\n`,
    )
  })

  it('replaces only what stands for a reference, and says why it leaves the rest', () => {
    const replaceable = (expression: string, prelude = '') => {
      const text = `import { ApiCheck, CheckGroupV2, Frequency } from 'checkly/constructs'
import * as groups from './groups'
import { imported, helper } from './groups'
import { elsewhere } from './other'
const constant = new CheckGroupV2('c', {})
const fromId = CheckGroupV2.fromId(7)
let variable = constant
const selected = process.env.PROD ? constant : fromId
const made = makeGroup()
${prelude}
new ApiCheck('api', { group: ${expression} })
const later = new CheckGroupV2('l', {})
`
      const source = parseSource(FILE, text)
      const resolution = resolvePath(findConstructOptions(source, 'api', NAMES), ['group'], { replaceable: () => true, replaceNull: true })
      if (resolution.kind !== 'found') {
        throw new Error(`no group in ${expression}`)
      }
      const options = findConstructOptions(source, 'api', NAMES)
      // `imported` is a construct the codegen knows from ./groups; `helper` is not.
      return isReplaceableReference(resolution.node, source, options.range[0], [friend('imported')])
    }
    for (const expression of [
      'null', '\'x\'', 'constant', 'fromId', 'imported', 'CheckGroupV2.fromId(42)', '[constant, CheckGroupV2.fromId(1)]',
      '[{ component: constant, targetImpact: \'major\' }]', '{ constant }',
    ]) {
      expect(replaceable(expression), expression).toBe(true)
    }
    for (const expression of [
      // A choice the code makes, or a value it computes, is the user's.
      'selected', 'made', 'variable',
      // An import that is not a construct the codegen knows.
      'helper', 'elsewhere', 'groups',
      // Declared after the construct reads it.
      'later',
      'undeclared', 'groups.backend', 'makeGroup()', 'Frequency.fromId(1)', 'CheckGroupV2.fromId(id)',
      'CheckGroupV2.fromId(...ids)', 'Other.fromId(1)', '[...list]', '{ ...defaults }', 'cond ? constant : null',
    ]) {
      expect(replaceable(expression), expression).toBe(false)
    }
    // A const declared inside a function is not a top-level binding.
    expect(replaceable('inner', 'function f () { const inner = 1 }')).toBe(false)
    expect(REFERENCE_RECEIVERS).toEqual(expect.arrayContaining([
      'AlertChannel', 'EmailAlertChannel', 'WebhookAlertChannel', 'CheckGroupV1', 'CheckGroupV2', 'PrivateLocation',
      'StatusPage', 'StatusPageService', 'StatusPageV3', 'StatusPageV3Component',
    ]))
    expect(REFERENCE_RECEIVERS).not.toContain('Frequency')

    const result = applyTo(SOURCE.replace('group: null', 'group: groups.backend'), [group(42)])
    expect(result.skipped.map(edit => edit.reason)).toEqual(['group is spelled with an expression this tool cannot replace'])
    const choice = applyTo(SOURCE
      .replace('\nnew ApiCheck', '\nconst selectedGroup = process.env.PROD ? CheckGroupV2.fromId(1) : CheckGroupV2.fromId(2)\nnew ApiCheck')
      .replace('group: null', 'group: selectedGroup'), [group(42)])
    expect(choice.applied).toEqual([])
    expect(choice.skipped.map(edit => edit.reason)).toEqual(['group is spelled with an expression this tool cannot replace'])
  })
})
