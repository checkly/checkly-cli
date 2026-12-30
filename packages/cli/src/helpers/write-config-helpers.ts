import * as recast from 'recast'
import path from 'node:path'
import fs from 'node:fs/promises'
import { namedTypes as n } from 'ast-types'

export function findPropertyByName (ast: any, name: string): recast.types.namedTypes.Property | undefined {
  let node
  recast.visit(ast, {
    visitProperty (path: any) {
      const { key } = path.node
      // A quoted name counts only directly in the given object, not in a spread or elsewhere in a file.
      if (key.name === name || (key.value === name && unwrap(ast).properties?.includes(path.node))) {
        node = path.node
      }
      return false
    },
  })
  return node
}

/** The value itself for `value as T`, `value satisfies T`, `<T>value`, `value!` and `(value)`. */
function unwrap (node: any): any {
  switch (node?.type) {
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSTypeAssertion':
    case 'TSNonNullExpression':
    case 'ParenthesizedExpression':
      return unwrap(node.expression)
    default:
      return node
  }
}

/**
 * The `checks` section of a Checkly config, or nothing when the config has
 * none that can be edited, such as `checks: someVariable`.
 */
export function findEditableChecks (ast: any): recast.types.namedTypes.Property | undefined {
  const checks = findPropertyByName(ast, 'checks')
  return n.ObjectExpression.check(unwrap(checks?.value)) ? checks : undefined
}

export function addOrReplaceItem (ast: any, node: any, name: string) {
  const item = findPropertyByName(ast, name)
  if (item) {
    item.value = node.value
  } else {
    unwrap(ast).properties.push(node)
  }
}

/** The items of an array option: none without the option, and nothing when it is not an array literal. */
export function findArrayItems (ast: any, name: string): any[] | undefined {
  const item = findPropertyByName(ast, name)
  if (!item) {
    return []
  }
  const array = unwrap(item.value)
  return n.ArrayExpression.check(array) ? array.elements ?? [] : undefined
}

export function addItemToArray (target: any, node: any, name: string) {
  const ast = unwrap(target)
  if (!n.ObjectExpression.check(ast)) {
    throw new Error('AST node is not an ObjectExpression')
  }

  const item = findPropertyByName(ast, name)

  if (item) {
    const array = unwrap(item.value)
    if (n.ArrayExpression.check(array)) {
      array.elements = array.elements || []
      array.elements.push(node)
    } else {
      throw new Error(`Property "${name}" exists but is not an array`)
    }
  } else {
    ast.properties.push({
      type: 'Property',
      key: { type: 'Identifier', name },
      value: { type: 'ArrayExpression', elements: [node] },
      kind: 'init',
      computed: false,
      method: false,
      shorthand: false,
    })
  }
}

export async function reWriteChecklyConfigFile (data: string, fileName: string, dir: string) {
  await fs.writeFile(path.join(dir, fileName), data)
}
