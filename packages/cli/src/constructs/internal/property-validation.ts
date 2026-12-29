import { closestName } from '../../helpers/closest-name.js'
import { PropertySeverity, UnexpectedPropertyValueDiagnostic, UnknownPropertyDiagnostic } from '../construct-diagnostics.js'
import { Diagnostic, Diagnostics } from '../diagnostics.js'
import { Session } from '../session.js'
import { builderOptionsOf } from './builder-options.js'
import { getKnownProperties, KnownProperties, Shape } from './known-properties.js'

/** Name every supported value up to this many, and only the closest beyond. */
const MAX_LISTED_VALUES = 12

interface Finding {
  path: string
  diagnostic: Diagnostic
}

interface Context {
  known: KnownProperties
  /** What the properties belong to, for the message. */
  owner: string
  /**
   * Properties that only warn: settings a project shares between its checks,
   * which do nothing on a monitor without a runtime.
   */
  shared?: Record<string, number>
  findings: Finding[]
}

/**
 * Reports the properties of `props` that the construct does not have, and
 * values of a kind it cannot use. TypeScript reports most of these too, but
 * JavaScript projects have no types, and nothing makes the others run `tsc`.
 */
export async function validateConstructProperties (
  diagnostics: Diagnostics,
  construct: object,
  props: unknown,
): Promise<void> {
  const known = getKnownProperties()
  if (!known) {
    return
  }

  // The nearest class of ours, for projects that extend a construct. By
  // identity, since theirs can have the same name. Imported here because the
  // constructs import this module.
  const constructs = await import('../index.js')
  const ours = new Set<unknown>(Object.values(constructs))
  let cls: { name: string } | null = construct.constructor
  while (cls && !(ours.has(cls) && Object.hasOwn(known.constructs, cls.name))) {
    cls = Object.getPrototypeOf(cls)
  }
  if (!cls) {
    return
  }

  const context: Context = { known, owner: cls.name, findings: [] }
  if (construct instanceof constructs.Check) {
    context.shared = known.shapes[known.constructs.RuntimeCheck]?.properties
  }
  await checkValue(context, props, known.constructs[cls.name], '')

  // A class of the project's own may take properties of its own and pass
  // them all on.
  const isOwnClass = cls !== construct.constructor
  report(diagnostics, context.findings.filter(({ path, diagnostic }) =>
    !(isOwnClass && diagnostic instanceof UnknownPropertyDiagnostic && !/[.[]/.test(path))))
}

/** The same for the contents of checkly.config.ts. */
export async function validateConfigProperties (diagnostics: Diagnostics, config: unknown): Promise<void> {
  const known = getKnownProperties()
  if (!known) {
    return
  }

  const context: Context = { known, owner: 'the Checkly config', findings: [] }
  await checkValue(context, config, known.config, '')
  report(diagnostics, context.findings)
}

async function checkValue (context: Context, value: unknown, shapeId: number, path: string): Promise<void> {
  const shape = context.known.shapes[shapeId]

  // An unset value is the same as leaving the property out.
  if (value === undefined || value === null || shape.open) {
    return
  }

  if (Array.isArray(value)) {
    if (shape.items !== undefined) {
      for (const [index, item] of value.entries()) {
        await checkValue(context, item, shape.items, `${path}[${index}]`)
      }
    } else if (!shape.instance) {
      addUnexpectedValue(context, path, value, shape)
    }
    return
  }

  if (isPlainObject(value)) {
    if (shape.properties) {
      await checkProperties(context, value, shape.properties, path)
      await checkBuilderOptions(context, value, path)
    } else if (!shape.instance) {
      addUnexpectedValue(context, path, value, shape)
    }
    return
  }

  // Instances of classes check themselves.
  if (typeof value !== 'object' && typeof value !== 'function' && !await isExpectedPrimitive(context, value, shape)) {
    addUnexpectedValue(context, path, value, shape)
  }
}

async function checkProperties (
  context: Context,
  value: Record<string, unknown>,
  properties: Record<string, number>,
  path: string,
): Promise<void> {
  const join = (name: string) => path ? `${path}.${name}` : name

  for (const [name, propertyValue] of Object.entries(value)) {
    if (propertyValue === undefined) {
      continue
    }

    if (Object.hasOwn(properties, name)) {
      await checkValue(context, propertyValue, properties[name], join(name))
      continue
    }

    const suggestion = suggestProperty(context.known.shapes, name, properties)
    context.findings.push({
      path: join(name),
      diagnostic: new UnknownPropertyDiagnostic(join(name), {
        owner: context.owner,
        suggestion: suggestion && join(suggestion),
        severity: !path && context.shared && Object.hasOwn(context.shared, name) ? 'warning' : severity(),
      }),
    })
  }
}

function severity (): PropertySeverity {
  return Session.failOnUnknownProperties ? 'error' : 'validate-error'
}

/** The options of a builder that did not make it into its result, `value`. */
async function checkBuilderOptions (context: Context, value: object, path: string): Promise<void> {
  const given = builderOptionsOf(value)
  const shapeId = given && context.known.builderOptions[given.type]
  if (shapeId !== undefined) {
    const { findings } = context
    const options: Context = { known: context.known, owner: given!.builder, findings: [] }
    await checkValue(options, given!.options, shapeId, path)
    // The result carries the values of the options it knows, checked already.
    findings.push(...options.findings.filter(({ path }) => !findings.some(finding => finding.path === path)))
  }
}

/**
 * The property `name` was probably meant to be: one of the same name a level
 * deeper (`url` for `request.url`), or a similar one.
 */
function suggestProperty (shapes: Shape[], name: string, properties: Record<string, number>): string | undefined {
  const deeper = Object.entries(properties)
    .filter(([, shapeId]) => {
      const nested = shapes[shapeId].properties
      return nested && Object.hasOwn(nested, name)
    })
  if (deeper.length === 1) {
    return `${deeper[0][0]}.${name}`
  }
  return closestName(name, Object.keys(properties))
}

async function isExpectedPrimitive (
  context: Context,
  value: unknown,
  shape: Shape,
): Promise<boolean> {
  const primitives: string[] = shape.primitives ?? []
  if (primitives.includes(typeof value) || shape.values?.includes(value as string | number)) {
    return true
  }
  if (shape.location && typeof value === 'string') {
    // Asked only about a location this version does not know: Checkly may
    // have added it since.
    return context.known.locations.includes(value) || await Session.isAvailableLocation(value) !== false
  }
  // Environment variables are strings, and Checkly converts these.
  if (typeof value === 'string') {
    const number = value.trim() === '' ? NaN : Number(value)
    return (primitives.includes('number') && Number.isFinite(number))
      || shape.values?.includes(number)
      || (primitives.includes('boolean') && ['true', 'false'].includes(value.toLowerCase()))
  }
  // So is a number where a string belongs, such as a tag.
  return typeof value === 'number' && primitives.includes('string')
}

function addUnexpectedValue (context: Context, path: string, value: unknown, shape: Shape): void {
  context.findings.push({
    path,
    diagnostic: new UnexpectedPropertyValueDiagnostic(path, {
      reason: explainValue(context, value, shape),
      severity: severity(),
    }),
  })
}

function explainValue (context: Context, value: unknown, shape: Shape): string {
  if (shape.location) {
    return `Checkly has no location ${describeValue(value, shape)}.`
      + didYouMean(typeof value === 'string' ? closestName(value, context.known.locations) : undefined)
  }

  const names = shape.values?.filter(value => typeof value === 'string') ?? []
  const values = (shape.values ?? []).filter(value =>
    // Some are taken in upper and lower case; once is enough.
    typeof value !== 'string' || value === value.toUpperCase() || !names.includes(value.toUpperCase()))

  const expected = shape.primitives?.map(type => `a ${type}`) ?? []
  if (shape.items !== undefined) {
    expected.push('a list')
  }
  if (shape.properties) {
    expected.push('an object')
  }
  if (values.length > 0) {
    expected.push(values.length > MAX_LISTED_VALUES
      ? 'a supported value'
      : `one of ${values.map(value => JSON.stringify(value)).join(', ')}`)
  }

  return `Expected ${expected.join(' or ') || 'no value'}, but got ${describeValue(value, shape)}.`
    + didYouMean(typeof value === 'string'
      ? closestName(value, values.filter(value => typeof value === 'string'))
      : undefined)
}

function didYouMean (suggestion: string | undefined): string {
  return suggestion === undefined ? '' : ` Did you mean "${suggestion}"?`
}

/**
 * Shows the value itself only where a short one is expected: a string in
 * place of an object can hold credentials, and this ends up in CI logs.
 */
function describeValue (value: unknown, shape: Shape): string {
  if (Array.isArray(value)) {
    return 'a list'
  }
  if (typeof value === 'object') {
    return 'an object'
  }
  if (typeof value === 'string' && !shape.location && !shape.values && !shape.primitives) {
    return 'a string'
  }
  const shown = typeof value === 'string' ? JSON.stringify(value) : String(value)
  return shown.length > 60 ? `${shown.slice(0, 57)}...` : shown
}

function report (diagnostics: Diagnostics, findings: Finding[]): void {
  const reported = diagnostics.observations.flatMap(propertiesOf)
  for (const { path, diagnostic } of findings) {
    // The construct's own validation explains its properties better.
    if (!reported.some(property => isWithin(path, property) || isWithin(property, path))) {
      diagnostics.add(diagnostic)
    }
  }
}

/** The properties a diagnostic is about. */
function propertiesOf (diagnostic: Diagnostic): string[] {
  const { underlying, property, property1, property2 } = diagnostic as Diagnostic & {
    underlying?: Diagnostic
    property?: string
    property1?: string
    property2?: string
  }
  return underlying ? propertiesOf(underlying) : [property, property1, property2].filter(name => name !== undefined)
}

function isWithin (path: string, ancestor: string): boolean {
  return path === ancestor || path.startsWith(`${ancestor}.`) || path.startsWith(`${ancestor}[`)
}

function isPlainObject (value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const prototype = Object.getPrototypeOf(value)
  return prototype === null || prototype === Object.prototype
}
