import * as acorn from 'acorn'

import { loadOxcParser, parseWithOxc } from '../services/oxc-parser.js'

export function parse (source: string) {
  try {
    return parseJavaScript(source)
  } catch (err) {
    // The config is usually a .ts file, and acorn only reads JavaScript.
    try {
      return parseTypeScript(source)
    } catch {
      throw err
    }
  }
}

function parseTypeScript (source: string) {
  const { program, comments } = parseWithOxc(loadOxcParser(), 'checkly.config.ts', source, { preserveParens: false })
  const ast = { ...program, comments, tokens: [] }
  addLocations(ast, source)
  return ast
}

/** Recast finds the text of a node by line and column; oxc only gives offsets. */
function addLocations (root: object, source: string) {
  const position = (offset: number) => {
    const lines = source.slice(0, offset).split(/\r\n|[\n\r\u2028\u2029]/)
    return { line: lines.length, column: lines[lines.length - 1].length }
  }
  const visit = (value: any) => {
    if (value === null || typeof value !== 'object') {
      return
    }
    if (typeof value.start === 'number' && typeof value.end === 'number') {
      value.loc = { start: position(value.start), end: position(value.end) }
    }
    for (const [key, child] of Object.entries(value)) {
      if (key !== 'loc') {
        visit(child)
      }
    }
  }
  visit(root)
}

function parseJavaScript (source: string) {
  const comments: acorn.Comment[] = []
  const tokens: acorn.Token[] = []
  const ast = acorn.parse(source, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    locations: true,
    allowImportExportEverywhere: true,
    allowReturnOutsideFunction: true,
    onComment: comments,
    onToken: tokens,
  })
  if (!(ast as any).comments) {
    (ast as any).comments = comments
  }
  if (!(ast as any).tokens) {
    (ast as any).tokens = tokens
  }
  return ast
}
