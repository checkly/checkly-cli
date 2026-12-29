import path from 'node:path'

import type { TSESTree } from '@typescript-eslint/types'

import {
  ASSERTION_BUILDERS,
  buildHelperValue,
  elementComment,
  type HelperEdit,
  helperClass,
  isGlobalHelper,
  isHelperEdit,
  isReplaceableByHelper,
  isReplaceableReference,
  LeftAtDefault,
  type ListElement,
  matchesValue,
  renderExpression,
  type SourceEdit,
} from './helper-edit.js'
import {
  appendImports, appendModuleImports, moduleBinding, removeUnusedImports, resolveImports, specifierText,
} from './imports.js'
import { pathsUnder } from '../../constructs/internal/codegen/index.js'
import { ArrayValue } from '../../sourcegen/index.js'
import { isDeepStrictEqual } from 'node:util'

import {
  type AppliedEdit,
  detectStyle,
  type EditResult,
  type ValueLayout,
  evaluateLiteral,
  indentationAt,
  insertionSplice,
  describe,
  isMultiLine,
  listText,
  isPlainLiteral,
  memberColumn,
  renderValue,
  templateLiteral,
  resolvePath,
  type SkippedEdit,
  type SourceStyle,
  trailingCommaOf,
} from './literal-edit.js'
import {
  checklyBindings,
  CONSTRUCTS_MODULE,
  declaresName,
  localBinding,
  memberName,
  type Node,
  type ParsedSource,
  parseSource,
  spelledOutPaths,
  type Splice,
  walk,
  WriteBackSkipped,
} from './source-file.js'

export type { HelperEdit, SourceEdit }

export interface AppliedEdits extends EditResult {
  /**
   * The edits neither applied nor skipped because `checkly import` leaves
   * their value out at its default: a member of a group the code does not
   * need to spell.
   */
  leftAtDefault: SourceEdit[]
}

/**
 * Applies literal and helper edits to the text of `source` inside `options`,
 * one of its nodes. Edits are resolved against the original ranges and
 * spliced from the end of the file backwards, so no edit shifts another.
 * Two edits that touch the same bytes cannot both be right: a replacement
 * wins over an insertion into the object it replaces, and otherwise the
 * first listed wins; the loser is skipped. Replacements are reported before
 * insertions. An edit whose text equals what the code already holds is
 * neither applied nor skipped: there is nothing to do.
 *
 * A helper edit that references a class the file does not import gets it
 * added to the file's `checkly/constructs` import in the same pass, and a
 * reference to a construct another file exports gets an import of that
 * file; when that is not possible, the edit is skipped with the reason. The
 * result is text only: to edit it again, parse it again.
 */
export function applyEdits (
  source: ParsedSource,
  options: TSESTree.ObjectExpression,
  given: readonly SourceEdit[],
): AppliedEdits {
  const edits = given.map(edit => atRenamedPath(options, edit))
  const { text, program } = source
  const style = detectStyle(source, options)
  // The properties the construct spells out stay spelled out, whatever
  // value they get: an option its author wrote down must not vanish because
  // Checkly's value for it is the builder's default.
  const spelledOut = spelledOutPaths(options)
  const applied: AppliedEdit[] = []
  // Skips are found in two passes (resolution, then range claims) and are
  // reported in the order the edits were given.
  const skips: { index: number, skipped: SkippedEdit }[] = []
  const skip = (edit: SourceEdit, reason: string) =>
    skips.push({ index: edits.indexOf(edit), skipped: { ...edit, reason } })
  const leftAtDefault: SourceEdit[] = []

  const replacements: (Rendered & { splice: Splice, previous: string })[] = []
  const insertions = new Map<TSESTree.ObjectExpression, (Rendered & { key: string })[]>()
  // An object gets one member per key; a second edit of the same key is skipped.
  const insert = (parent: TSESTree.ObjectExpression, entry: Rendered & { key: string }) => {
    const pending = insertions.get(parent) ?? []
    if (pending.some(other => other.key === entry.key)) {
      skip(entry.edit, 'overlaps another edit')
      return
    }
    pending.push(entry)
    insertions.set(parent, pending)
  }

  for (const edit of edits) {
    try {
      const helper = isHelperEdit(edit) ? edit : undefined
      if (helper?.helper === 'list') {
        const rendered = renderList(source, options.range[0], style, helper, spelledOut, options)
        if (rendered.kind === 'replacement') {
          replacements.push(rendered.entry)
        } else {
          insert(rendered.parent, rendered.entry)
        }
        continue
      }
      const classed = helper?.helper === 'reference' ? undefined : helper
      // Any assertion builder spells the property; the other kinds have one class each.
      const classes = classed === undefined ? [] : classed.helper === 'assertions' ? ASSERTION_BUILDERS : [helperClass(classed)]
      // A global such as `Date` is bound in every file under its own name,
      // unless the file binds the name to something of its own.
      const global = classed !== undefined && isGlobalHelper(classed)
      if (global && classes.some(name => declaresName(program, name))) {
        skip(edit, `${classes.join(', ')} is bound to something else in this file`)
        continue
      }
      const locals = global ? new Set(classes) : checklyBindings(program, new Set(classes))
      const resolution = helper === undefined
        ? resolvePath(options, edit.path)
        : classed === undefined
          ? resolvePath(options, edit.path, {
              replaceable: node =>
                isReplaceableReference(node, source, options.range[0], helper.reference?.friends ?? []),
              refusal: at => `${at} is spelled with an expression this tool cannot replace`,
              replaceNull: true,
              shorthand: true,
            })
          : resolvePath(options, edit.path, {
              replaceable: node => isReplaceableByHelper(node, locals),
              expected: `a literal or a ${helperClass(classed)} expression`,
              replaceNull: true,
            })
      if (resolution.kind === 'unsupported') {
        skip(edit, resolution.reason)
        continue
      }
      // A sibling the helper's property replaces (`doubleCheck` beside a
      // retry strategy) means the code says something else about it; a
      // spread could carry one too.
      const unless = helper?.unless ?? []
      const siblings = resolution.parent.type === 'ObjectExpression' ? resolution.parent.properties : []
      const conflict = unless.length === 0
        ? undefined
        : siblings.find(property => property.type === 'SpreadElement' || unless.includes(memberName(property) ?? ''))
      if (conflict !== undefined) {
        const name = conflict.type === 'SpreadElement' ? 'a spread' : memberName(conflict)
        skip(edit, `${name} is set in the code; replace it with ${edit.path.join('.')} by hand`)
        continue
      }
      if (resolution.kind === 'found') {
        const { node } = resolution
        const previous = text.slice(node.range[0], node.range[1])
        // The lists in the new text are laid out like the lists the replaced
        // node holds; a node without one (a number, a constant, null) is laid
        // out like the object holding it, as an inserted member would be.
        const model = firstList(node) ?? resolution.parent
        // Its objects of scalars copy the form of the first such object it
        // holds; the containers around them do not decide it.
        const object = firstOf(node, isPlainObjectNode)
        const rendered = render(source, options.range[0], style, edit, helper, spelledOut, {
          column: indentationAt(text, node.range[0]),
          inline: !isMultiLine(text, model),
          trailingComma: trailingCommaOf(source, model) !== undefined,
          objects: object === undefined ? undefined : isMultiLine(text, object) ? 'expanded' : 'inline',
        }, node)
        // Nothing to do when the code already holds the value: the same
        // text, or for an expression the same structure however spelled.
        const unchanged = rendered.text === previous
          || (rendered.expression !== undefined
            && matchesValue(node, rendered.expression.value, rendered.expression.locals))
        if (!unchanged) {
          // A shorthand member (`{ service }`) gets its key back.
          const spliced = resolution.shorthand === undefined ? rendered.text : `${resolution.shorthand}: ${rendered.text}`
          const splice = { start: node.range[0], end: node.range[1], text: spliced }
          replacements.push({ ...rendered, splice, previous })
        }
        continue
      }
      const { parent, key } = resolution
      const rendered = render(source, options.range[0], style, edit, helper, spelledOut, {
        column: memberColumn(text, parent, style),
        inline: !isMultiLine(text, parent),
        trailingComma: trailingCommaOf(source, parent) !== undefined,
      })
      insert(parent, { ...rendered, key })
    } catch (err) {
      if (err instanceof LeftAtDefault) {
        leftAtDefault.push(edit)
        continue
      }
      if (err instanceof WriteBackSkipped) {
        skip(edit, err.message)
        continue
      }
      throw err
    }
  }

  // The classes the rendered expressions reference and the file lacks: an
  // edit whose class cannot be added is dropped before any range is claimed.
  const pendingAll = [...replacements, ...[...insertions.values()].flat()]
  const imports = resolveImports(source, pendingAll.flatMap(entry => entry.needs))
  const refusal = (entry: Rendered): string | undefined => {
    for (const name of entry.needs) {
      const reason = imports.refused.get(name)
      if (reason !== undefined) {
        return reason
      }
    }
    return undefined
  }

  const splices: Splice[] = []
  const claim = (splice: Splice): boolean => {
    const clash = splices.some(other => splice.start < other.end && other.start < splice.end)
    if (!clash) {
      splices.push(splice)
    }
    return !clash
  }
  const used = new Set<string>()
  const unbound = new Set<string>()
  const modules: Rendered['modules'][number][] = []
  const importing: SourceEdit[] = []
  // A file imports a module's default export under one local. Edits
  // rendered with different codegen contexts may have bound it to different
  // ones (a name another construct took in one of them), so the first edit
  // written picks it, and one that calls it something else is skipped
  // rather than written with a name the file would not bind.
  const defaultLocals = new Map<string, string>()
  const defaultClash = (entry: Rendered, chosen: Map<string, string>): string | undefined => {
    for (const need of entry.modules) {
      const local = need.name === 'default' ? chosen.get(need.specifier) : undefined
      if (local !== undefined && local !== need.alias) {
        return `another edit imports the default export of '${need.specifier}' as ${local};`
          + ' edit this reference by hand'
      }
    }
    return undefined
  }
  const chooseDefaults = (entry: Rendered, chosen: Map<string, string>) => {
    for (const need of entry.modules) {
      if (need.name === 'default' && need.alias !== undefined && !chosen.has(need.specifier)) {
        chosen.set(need.specifier, need.alias)
      }
    }
  }
  const accept = (entry: Rendered, previous?: string) => {
    const { edit, text: rendered, form, expected, expression, list } = entry
    applied.push({ path: edit.path, value: edit.value, previous, rendered, form, expected, expression, list })
    entry.needs.forEach(name => used.add(name))
    entry.unbound?.forEach(name => unbound.add(name))
    chooseDefaults(entry, defaultLocals)
    if (entry.modules.length > 0) {
      importing.push(edit)
    }
    for (const need of entry.modules) {
      if (!modules.some(other => other.specifier === need.specifier && specifierText(other) === specifierText(need))) {
        modules.push(need)
      }
    }
  }

  for (const entry of replacements) {
    const reason = refusal(entry) ?? defaultClash(entry, defaultLocals)
    if (reason !== undefined) {
      skip(entry.edit, reason)
    } else if (!claim(entry.splice)) {
      skip(entry.edit, 'overlaps another edit')
    } else {
      accept(entry, entry.previous)
    }
  }

  for (const [parent, pending] of insertions) {
    // The insertions into one object are written together, so each is
    // checked against the default locals of those before it too.
    const batchDefaults = new Map(defaultLocals)
    const allowed = pending.filter(entry => {
      const reason = refusal(entry) ?? defaultClash(entry, batchDefaults)
      if (reason !== undefined) {
        skip(entry.edit, reason)
      } else {
        chooseDefaults(entry, batchDefaults)
      }
      return reason === undefined
    })
    if (allowed.length === 0) {
      continue
    }
    const members = allowed.map(entry => ({ key: entry.key, rendered: entry.text }))
    const splice = insertionSplice(text, source, parent, members, style)
    if (!claim(splice)) {
      for (const { edit } of allowed) {
        skip(edit, 'overlaps another edit')
      }
      continue
    }
    allowed.forEach(entry => accept(entry))
  }

  // Only the classes an applied edit references are imported; an edit
  // dropped above may have been the only one wanting a name. The import
  // lies outside the options object, so it cannot clash with an edit.
  const names = imports.missing.filter(name => used.has(name))
  const importSplice = appendImports(source, names)
  if (importSplice !== undefined) {
    claim(importSplice)
  }
  // The imports of the user's own modules go into the file's imports, or
  // on lines of their own after them, which is outside the options object
  // unless the options begin on the line of the last import. Then the edits
  // that need an import are left out and the rest planned again without
  // them.
  const moduleSplices = appendModuleImports(source, modules, options.range[0])
  const clashes = moduleSplices.some(splice =>
    splices.some(other => splice.start < other.end && other.start < splice.end))
  if (clashes) {
    const retried = applyEdits(source, options, edits.filter(edit => !importing.includes(edit)))
    const overlapping = importing.map(edit => ({ ...edit, reason: 'overlaps another edit' }))
    // A skip carries its edit's path array, which tells the edits apart.
    const order = (edit: SourceEdit) => edits.findIndex(candidate => candidate.path === edit.path)
    return {
      ...retried,
      skipped: [...retried.skipped, ...overlapping].sort((a, b) => order(a) - order(b)),
    }
  }
  moduleSplices.forEach(splice => claim(splice))

  splices.sort((a, b) => b.start - a.start)
  let result = text
  for (const splice of splices) {
    result = result.slice(0, splice.start) + splice.text + result.slice(splice.end)
  }
  // An element removed from a list may have been the last reader of a class
  // the file imports from `checkly/constructs`; the edited text decides
  // which are left unread.
  const pruned = unbound.size === 0
    ? { text: result, removed: [] }
    : removeUnusedImports(parseSource(source.path, result), [...unbound])
  const skipped = skips.sort((a, b) => a.index - b.index).map(entry => entry.skipped)
  return {
    text: pruned.text,
    applied,
    skipped,
    leftAtDefault,
    imports: [
      ...names.map(name => ({ name, from: CONSTRUCTS_MODULE })),
      ...modules.map(need => ({ name: specifierText(need), from: need.specifier })),
    ],
    unimported: pruned.removed,
  }
}

/**
 * A literal edit of a renamed prop whose code still sets the first name, and
 * not the new one, at the first name: the code keeps the name it uses, and a
 * new member beside it would leave two names for one value.
 */
function atRenamedPath (options: TSESTree.ObjectExpression, edit: SourceEdit): SourceEdit {
  if (isHelperEdit(edit) || edit.renamedFrom === undefined) {
    return edit
  }
  const path = [...edit.path.slice(0, -1), edit.renamedFrom]
  const missing = (at: readonly string[]) => resolvePath(options, at).kind === 'missing'
  return missing(edit.path) && !missing(path) ? { ...edit, path } : edit
}

/**
 * Whether a re-parse of the edited text holds, at the edit's path, what the
 * edit meant: the value a literal evaluates to, or the expression a helper
 * edit was rendered from (its classes under the names it was rendered with);
 * for a list edit of an array the code held, the text of the elements it
 * kept followed by the elements it appended. `text` is the text `options`
 * was parsed from. A splice that produced anything else is a bug, and the
 * user's source is not the place to find out.
 */
export function readsBack (options: TSESTree.ObjectExpression, edit: AppliedEdit, text: string): boolean {
  if (edit.list !== undefined && edit.expression !== undefined) {
    const resolution = resolvePath(options, edit.path, { replaceable: () => true })
    const { kept } = edit.list
    const added = edit.expression.value
    if (resolution.kind !== 'found' || resolution.node.type !== 'ArrayExpression' || !(added instanceof ArrayValue)) {
      return false
    }
    const elements = resolution.node.elements
    return elements.length === kept.length + added.value.length
      && elements.every((element, index) => element !== null && element.type !== 'SpreadElement' && (index < kept.length
        ? text.slice(element.range[0], element.range[1]) === kept[index]
        : matchesValue(element, added.value[index - kept.length], edit.expression!.locals)))
  }
  if (edit.expression === undefined) {
    const resolution = resolvePath(options, edit.path)
    return resolution.kind === 'found' && isDeepStrictEqual(evaluateLiteral(resolution.node), edit.expected)
  }
  const resolution = resolvePath(options, edit.path, { replaceable: () => true, replaceNull: true, shorthand: true })
  return resolution.kind === 'found' && matchesValue(resolution.node, edit.expression.value, edit.expression.locals)
}

interface Rendered {
  edit: SourceEdit
  text: string
  form: AppliedEdit['form']
  expected?: unknown
  expression?: AppliedEdit['expression']
  list?: AppliedEdit['list']
  /** The names the text replaced read and the new text may not: their imports go if nothing else reads them. */
  unbound?: string[]
  /** Classes the text references that the file does not bind yet. */
  needs: string[]
  /** Constructs of other files the text references that the file does not import yet, with the specifier to import them by. */
  modules: { name: string, alias?: string, specifier: string }[]
}

/**
 * The text for one edit: a literal for a literal edit, or for a helper edit
 * whose target is a plain literal and which offers a literal alternative;
 * otherwise the helper expression, with the classes and constructs it
 * references under the names the file binds them to, and the rest listed as
 * needed.
 *
 * @throws WriteBackSkipped for a construct of another file the file cannot
 * import (`moduleBinding`).
 */
function render (
  source: ParsedSource,
  /** The offset of the construct's options, which every name the text references must be bound before. */
  before: number,
  style: SourceStyle,
  edit: SourceEdit,
  helper: HelperEdit | undefined,
  spelledOut: ReadonlySet<string>,
  layout: ValueLayout & { listComments?: boolean },
  node?: Node,
): Rendered {
  const at = edit.path.join('.')
  if (helper === undefined) {
    // A multi-line string over a template literal stays one; anything else
    // is quoted the way the file quotes.
    const template = node?.type === 'TemplateLiteral' && typeof edit.value === 'string' && edit.value.includes('\n')
      ? templateLiteral(edit.value)
      : undefined
    const text = template ?? renderValue(edit.value, style, { ...layout, at })
    return { edit, text, form: 'literal', expected: edit.value, needs: [], modules: [] }
  }
  if (node !== undefined && helper.literalAlternative !== undefined && isPlainLiteral(node)) {
    const expected = helper.literalAlternative
    return { edit, text: renderValue(expected, style, { ...layout, at }), form: 'literal', expected, needs: [], modules: [] }
  }
  const { program } = source
  // The options the replaced expression spells out, by name: of the helpers,
  // only the retry strategy's codegen leaves an option out for holding the
  // builder's default, so only it reads the list.
  const built = buildHelperValue(helper, pathsUnder(spelledOut, at))
  const locals = new Map<string, string>()
  const needs: string[] = []
  for (const name of built.imports) {
    const bound = localBinding(program, name)
    locals.set(name, bound ?? name)
    if (bound === undefined) {
      needs.push(name)
    }
  }
  const modules: Rendered['modules'] = []
  for (const request of built.modules) {
    const identifier = request.alias ?? request.name
    // A construct of the edited file itself goes by its variable there.
    if (path.resolve(request.from) === path.resolve(source.path)) {
      locals.set(identifier, request.name)
      continue
    }
    const friend = helper.reference?.friends.find(candidate =>
      candidate.filePath === request.from && candidate.exportName === request.name)
    const label = friend === undefined ? request.name : `${friend.className} '${friend.logicalId}'`
    const binding = moduleBinding(source, { ...request, label }, before)
    if (binding.kind === 'refused') {
      throw new WriteBackSkipped(binding.reason)
    }
    if (binding.kind === 'bound') {
      locals.set(identifier, binding.local)
    } else {
      locals.set(identifier, identifier)
      modules.push({ name: request.name, alias: request.alias, specifier: binding.specifier })
    }
  }
  const rendered = renderExpression(built.value, style, { ...layout, locals })
  return { edit, text: rendered, form: 'helper', expression: { value: built.value, locals }, needs, modules }
}

/**
 * The splice of a list edit (`ListChange`). An array literal the code holds is edited element by
 * element (`listText`): its elements are known by position, so it has to be
 * the array the construct was loaded from, with no spread or hole and as
 * many elements as the construct's list. A list the code does not set is
 * added whole, as the construct holds it with the changes made. The new
 * elements are built by the edit's builder and bound like a reference
 * edit's (`render`); anything else in the code's place (a variable, a
 * spread, a call) is refused, naming what it is.
 *
 * @throws WriteBackSkipped with the reason a list cannot be edited.
 */
function renderList (
  source: ParsedSource,
  before: number,
  style: SourceStyle,
  edit: Extract<HelperEdit, { helper: 'list' }>,
  spelledOut: ReadonlySet<string>,
  options: TSESTree.ObjectExpression,
):
  | { kind: 'replacement', entry: Rendered & { splice: Splice, previous: string } }
  | { kind: 'insertion', parent: TSESTree.ObjectExpression, entry: Rendered & { key: string } } {
  const { text } = source
  const at = edit.path.join('.')
  const { list } = edit
  // The elements are built as one reference edit of the list, so their
  // classes and constructs are bound once.
  const elements = (value: readonly ListElement[], layout: ValueLayout & { listComments?: boolean }) => {
    const reference: HelperEdit = { path: edit.path, value, helper: 'reference', reference: edit.reference }
    return render(source, before, style, reference, reference, spelledOut, layout)
  }
  const resolution = resolvePath(options, edit.path, { replaceable: () => true, replaceNull: true, shorthand: true })
  if (resolution.kind === 'unsupported') {
    throw new WriteBackSkipped(resolution.reason)
  }
  if (resolution.kind === 'missing') {
    if ('refused' in list.missing) {
      throw new WriteBackSkipped(list.missing.refused)
    }
    const { parent, key } = resolution
    // A new list laid out one element per line names what each `fromId()`
    // element refers to, as `checkly import` does.
    const rendered = elements(list.missing, {
      column: memberColumn(text, parent, style),
      inline: !isMultiLine(text, parent),
      trailingComma: trailingCommaOf(source, parent) !== undefined,
      listComments: true,
    })
    return { kind: 'insertion', parent, entry: { ...rendered, edit, key } }
  }
  const { node } = resolution
  const spread = node.type === 'ArrayExpression' && node.elements.some(element => element?.type === 'SpreadElement')
  if (resolution.shorthand !== undefined || node.type !== 'ArrayExpression' || spread
    || node.elements.some(element => element === null)) {
    const what = resolution.shorthand !== undefined
      ? `the variable ${resolution.shorthand}`
      : spread ? 'a spread' : describe(node)
    throw new WriteBackSkipped(`${at} is not a literal list this tool can edit (${what}); edit it by hand`)
  }
  if (node.elements.length !== list.held.length) {
    throw new WriteBackSkipped(`${at} in the code does not line up with the list the construct was loaded with; `
      + 'edit it by hand')
  }
  // The planner removes only ids the list holds and adds only ids it does
  // not, so there is always something to write.
  const removed = new Set(list.held.flatMap((id, index) => id !== undefined && list.remove.includes(id) ? [index] : []))
  for (const index of removed) {
    const reason = unremovable(node.elements[index] as Node, list.noun, at)
    if (reason !== undefined) {
      throw new WriteBackSkipped(reason)
    }
  }
  const column = memberColumn(text, node, style)
  const built = list.add.length === 0
    ? undefined
    : elements(list.add.map(id => ({ id })), { column, inline: true, trailingComma: false })
  const added = built?.expression?.value instanceof ArrayValue ? built.expression.value.value : []
  const locals = built?.expression?.locals ?? new Map<string, string>()
  const members = added.map(value => ({
    text: renderExpression(value, style, { column, inline: true, trailingComma: false, locals }),
    comment: elementComment(value),
  }))
  const previous = text.slice(node.range[0], node.range[1])
  const rendered = listText(source, node, removed, members, style, at)
  const kept = node.elements.flatMap((element, index) =>
    element === null || removed.has(index) ? [] : [text.slice(element.range[0], element.range[1])])
  // The names the removed elements read, whose imports may now be unused.
  const unbound = [...new Set(node.elements.flatMap((element, index) => element === null || !removed.has(index)
    ? []
    : [...walk(element)].flatMap(inner => inner.type === 'Identifier' ? [inner.name] : [])))]
  return {
    kind: 'replacement',
    entry: {
      edit,
      text: rendered,
      form: 'helper',
      expression: { value: new ArrayValue(added), locals },
      list: { kept },
      unbound,
      needs: built?.needs ?? [],
      modules: built?.modules ?? [],
      splice: { start: node.range[0], end: node.range[1], text: rendered },
      previous,
    },
  }
}

/**
 * Why a list element cannot simply be taken out, if it cannot: only a
 * reference goes (a name, a member of one, a slug name or a `fromId()`
 * call with literal arguments). An element that declares its construct in
 * the list takes the construct with it, which the next deploy would then
 * delete; any other call may do the same.
 */
function unremovable (element: Node, noun: string, at: string): string | undefined {
  const name = (node: Node): boolean => node.type === 'Identifier'
    || (node.type === 'MemberExpression' && !node.computed && name(node.object))
  if (name(element) || (element.type === 'Literal' && typeof element.value === 'string')) {
    return undefined
  }
  if (element.type === 'CallExpression' && element.callee.type === 'MemberExpression' && !element.callee.computed
    && element.callee.property.type === 'Identifier' && element.callee.property.name === 'fromId'
    && name(element.callee.object) && element.arguments.every(argument => argument.type === 'Literal')) {
    return undefined
  }
  const declared = firstOf(element, (inner): inner is TSESTree.NewExpression => inner.type === 'NewExpression')
  if (declared !== undefined) {
    const [first] = declared.arguments
    const label = first?.type === 'Literal' && typeof first.value === 'string' ? ` '${first.value}'` : ''
    return `${at} declares the ${noun}${label} in the list; move it to its own variable or remove it by hand`
  }
  return `${at} spells the ${noun} to remove as ${describe(element)}, which this tool does not take out; `
    + 'remove it by hand'
}

/** The first node in `node`, itself included, in source order, that `test` holds for. */
function firstOf<T extends Node> (node: Node, test: (inner: Node) => inner is T): T | undefined {
  for (const inner of walk(node)) {
    if (test(inner)) {
      return inner
    }
  }
  return undefined
}

/** The first array or object literal in `node`, itself included. */
function firstList (node: Node): TSESTree.ArrayExpression | TSESTree.ObjectExpression | undefined {
  return firstOf(node, (inner): inner is TSESTree.ArrayExpression | TSESTree.ObjectExpression =>
    inner.type === 'ArrayExpression' || inner.type === 'ObjectExpression')
}

/**
 * Whether a node is an object whose members are all scalars or references
 * (a name, or a `fromId()` call with literal arguments): the objects the
 * renderer may keep on one line.
 */
function isPlainObjectNode (node: Node): node is TSESTree.ObjectExpression {
  const scalar = (value: Node): boolean => (value.type === 'Literal' && value.value === null)
    || (isPlainLiteral(value) && value.type !== 'ArrayExpression' && value.type !== 'ObjectExpression')
  const plainMember = (value: Node): boolean => {
    if (value.type === 'CallExpression') {
      const { callee } = value
      return callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier'
        && callee.property.name === 'fromId' && value.arguments.every(scalar)
    }
    return value.type === 'Identifier' || scalar(value)
  }
  // An empty object has no form to copy.
  return node.type === 'ObjectExpression' && node.properties.length > 0
    && node.properties.every(property => property.type === 'Property' && plainMember(property.value))
}
