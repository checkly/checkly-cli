import * as acorn from 'acorn'

import { loadOxcParser, parseWithOxc } from '../services/oxc-parser.js'

export function parse (source: string) {
  try {
    return parseJavaScript(source)
  } catch {
    // The config is usually a .ts file, and acorn only reads JavaScript.
    return parseTypeScript(source)
  }
}

function parseTypeScript (source: string) {
  // Recast finds parentheses through the tokens, which oxc doesn't give. Its
  // nodes for parentheses, on by default, keep recast from adding a second pair.
  const { program, comments } = parseWithOxc(loadOxcParser(), 'checkly.config.ts', source)
  const ast = { ...program, comments, tokens: [] }
  addLocations(ast, source)
  return ast
}

/** Recast finds the text of a node by line and column; oxc only gives offsets. */
function addLocations (root: object, source: string) {
  const lineStarts = [0]
  for (const lineBreak of source.matchAll(/\r\n|[\n\r\u2028\u2029]/g)) {
    lineStarts.push(lineBreak.index + lineBreak[0].length)
  }
  const position = (offset: number) => {
    let line = 0
    let end = lineStarts.length
    while (end - line > 1) {
      const middle = (line + end) >> 1
      if (lineStarts[middle] <= offset) {
        line = middle
      } else {
        end = middle
      }
    }
    return { line: line + 1, column: offset - lineStarts[line] }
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
