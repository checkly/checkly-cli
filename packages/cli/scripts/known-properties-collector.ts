import { join } from 'node:path'

import ts from 'typescript'

import type { KnownProperties, Shape } from '../src/constructs/internal/known-properties'

/**
 * Properties whose contents are not checked, because the types here do not
 * list everything that works.
 */
const OPEN_PROPERTIES = new Set([
  // Passed on to Playwright, which knows more options than our types name.
  'playwrightConfig',
  // Each entry becomes a PlaywrightCheck, which is checked itself.
  'playwrightChecks',
  // Checkly can add icons without a new CLI.
  'icon',
])

/** Options types of builders that drop what they do not know. */
const BUILDER_OPTIONS = /RetryStrategyOptions$/

/**
 * Reads the properties each construct and checkly.config.ts take off their
 * TypeScript types, so that JavaScript projects, and projects nobody type
 * checks, can be checked against them at runtime.
 */
export function collectKnownProperties (sourceDirectory: string): KnownProperties {
  const constructsPath = join(sourceDirectory, 'constructs/index.ts')
  const indexPath = join(sourceDirectory, 'index.ts')
  const configLoaderPath = join(sourceDirectory, 'services/checkly-config-loader.ts')

  const program = ts.createProgram([constructsPath, indexPath, configLoaderPath], {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    target: ts.ScriptTarget.ES2022,
    strict: true,
    skipLibCheck: true,
    noEmit: true,
    types: ['node'],
  })
  const checker = program.getTypeChecker()

  const exportsOf = (filePath: string) => {
    const sourceFile = program.getSourceFile(filePath)
    const moduleSymbol = sourceFile && checker.getSymbolAtLocation(sourceFile)
    if (!sourceFile || !moduleSymbol) {
      throw new Error(`Unable to read the types of ${filePath}`)
    }
    return {
      sourceFile,
      symbols: checker.getExportsOfModule(moduleSymbol).map(symbol =>
        symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol),
    }
  }

  const constructs = exportsOf(constructsPath)
  const configLoader = exportsOf(configLoaderPath)

  const region = exportsOf(indexPath).symbols.find(({ name }) => name === 'Region')
  const locations = region
    ? checker.getPropertiesOfType(checker.getDeclaredTypeOfSymbol(region)).map(({ name }) => name).sort()
    : []
  if (locations.length === 0) {
    throw new Error('Unable to read the locations off the Region type')
  }

  const shapes: Shape[] = []
  const shapeIds = new Map<string, number>()

  const shapeOf = (types: readonly ts.Type[]): number => {
    const members = [...new Set(types.flatMap(type => type.isUnion() ? type.types : [type]))]
    const key = members.map(type => (type as unknown as { id: number }).id).sort((a, b) => a - b).join()
    const existing = shapeIds.get(key)
    if (existing !== undefined) {
      return existing
    }

    const shape: Shape = {}
    const id = shapes.push(shape) - 1
    // Before looking at the members, since a type can contain itself.
    shapeIds.set(key, id)

    const values = new Set<string | number>()
    const primitives = new Set<'string' | 'number' | 'boolean'>()
    const items: ts.Type[] = []
    const properties = new Map<string, ts.Type[]>()

    for (const type of members) {
      if (type.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Never | ts.TypeFlags.Void)) {
        continue
      } else if (type.isStringLiteral() || type.isNumberLiteral()) {
        values.add(type.value)
      } else if (type.flags & ts.TypeFlags.BooleanLike) {
        primitives.add('boolean')
      } else if (type.flags & ts.TypeFlags.StringLike) {
        primitives.add('string')
      } else if (type.flags & ts.TypeFlags.NumberLike) {
        primitives.add('number')
      } else if (checker.isArrayType(type) || checker.isTupleType(type)) {
        items.push(...checker.getTypeArguments(type as ts.TypeReference))
      } else if (isBuiltIn(program, type)) {
        // A `Date`, which also works as the string it is sent as.
        shape.open = true
      } else if (type.symbol && type.symbol.flags & ts.SymbolFlags.Class) {
        shape.instance = true
      } else if (isPlainObjectType(checker, type)) {
        for (const property of checker.getPropertiesOfType(type)) {
          const propertyType = checker.getTypeOfSymbolAtLocation(property, constructs.sourceFile)
          properties.set(property.name, [...properties.get(property.name) ?? [], propertyType])
        }
        shape.properties ??= {}
      } else {
        // Anything goes: `any`, `object`, a function, a type parameter, or
        // `string & {}`, which keeps editors suggesting the literals beside it.
        shape.open = true
      }
    }

    if (primitives.size > 0) {
      shape.primitives = [...primitives]
    }
    if (values.size > 0) {
      // Checkly can add locations without a new CLI, so they are looked up
      // instead of being listed as the only values.
      const isLocation = values.size === locations.length && locations.every(location => values.has(location))
      if (isLocation) {
        shape.location = true
      } else {
        shape.values = [...values]
      }
    }
    if (items.length > 0) {
      shape.items = shapeOf(items)
    }
    if (shape.properties) {
      for (const [name, propertyTypes] of properties) {
        shape.properties[name] = OPEN_PROPERTIES.has(name) ? openShape() : shapeOf(propertyTypes)
      }
    }
    return id
  }

  let openShapeId: number | undefined
  const openShape = () => openShapeId ??= shapes.push({ open: true }) - 1

  const knownProperties: KnownProperties = { constructs: {}, builderOptions: {}, config: 0, locations, shapes }

  for (const symbol of constructs.symbols) {
    if (symbol.flags & ts.SymbolFlags.Class) {
      const [signature] = checker.getTypeOfSymbolAtLocation(symbol, constructs.sourceFile).getConstructSignatures()
      const [logicalId, props] = signature?.parameters ?? []
      if (logicalId?.name === 'logicalId' && props?.name === 'props') {
        knownProperties.constructs[symbol.name] = shapeOf([
          checker.getTypeOfSymbolAtLocation(props, constructs.sourceFile),
        ])
      }
    } else if (BUILDER_OPTIONS.test(symbol.name)) {
      knownProperties.builderOptions[symbol.name] = shapeOf([checker.getDeclaredTypeOfSymbol(symbol)])
    }
  }

  const config = configLoader.symbols.find(({ name }) => name === 'ChecklyConfig')
  if (!config) {
    throw new Error('Unable to find the ChecklyConfig type')
  }
  knownProperties.config = shapeOf([checker.getDeclaredTypeOfSymbol(config)])

  return knownProperties
}

/** An object literal's type: known properties only, no index signature, not callable. */
function isPlainObjectType (checker: ts.TypeChecker, type: ts.Type): boolean {
  return Boolean(type.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection))
    && checker.getPropertiesOfType(type).length > 0
    && checker.getIndexInfosOfType(type).length === 0
    && type.getCallSignatures().length === 0
}

/** An interface of JavaScript itself, such as `Date`. */
function isBuiltIn (program: ts.Program, type: ts.Type): boolean {
  return Boolean(type.symbol?.declarations?.some(declaration =>
    ts.isInterfaceDeclaration(declaration)
    && program.isSourceFileDefaultLibrary(declaration.getSourceFile())))
}
