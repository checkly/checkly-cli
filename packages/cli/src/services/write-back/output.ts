import path from 'node:path'

import * as acorn from 'acorn'
import chalk from 'chalk'

import type { Project, ProjectData } from '../../constructs/project.js'
import { padColumn, visWidth } from '../../formatters/render.js'
import { diffLines } from '../deploy-diff/diff-lines.js'
import { pathToPosix } from '../util.js'
import { pointerSegments } from '../deploy-diff/import-shape.js'
import { MARKER, PRETTY_RESOURCE_TYPES, styled } from '../deploy-diff/preview-output.js'
import type { WriteBackLine, WriteBackPlan, WriteBackSkip } from './plan.js'

/**
 * What `checkly deploy` and `checkly pull` print about writing the changes
 * made in Checkly into the code. Shaped like the plan the user just read: one header per resource
 * with its class, logical id and file, and under it the diff of the construct
 * source as it was against as it is now, in the plan's markers and colours.
 * What was not written is listed the same way, with the reason per property.
 */

export interface WriteBackOutputInput {
  writeBack: WriteBackPlan
  project: Project
  /** The directory file names are shown relative to. */
  cwd: string
}

const counted = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`

const sameResource = (a: { type: string, logicalId: string }, b: { type: string, logicalId: string }): boolean =>
  a.type === b.type && a.logicalId === b.logicalId

/** The class a resource is declared with, or its type when the project has no construct for it. */
function constructName ({ type, logicalId }: { type: string, logicalId: string }, project: Project): string {
  const construct = project.data[type as keyof ProjectData]?.[logicalId]
  return construct?.constructor.name ?? PRETTY_RESOURCE_TYPES[type] ?? type
}

/** The header line of a resource: marker, class, logical id, and the file when it is known. */
function header (
  marker: string,
  { type, logicalId }: { type: string, logicalId: string },
  file: string | undefined,
  project: Project,
): string {
  const name = constructName({ type, logicalId }, project)
  // With forward slashes on every platform, as the plan names the file.
  return `${marker} ${chalk.bold(name)} ${chalk.bold(logicalId)}`
    + (file !== undefined ? `  ${chalk.dim(pathToPosix(file))}` : '')
}

/**
 * Source on one line. A line comment (such as the name a `fromId()`
 * reference carries) becomes a block comment first, or it would swallow
 * the code joined after it. Source the tokenizer cannot read is joined as
 * it is.
 */
function oneLine (text: string): string {
  let flat = text
  try {
    const lineComments: Array<[number, number]> = []
    // Reading the tokens is what reports the comments.
    Array.from(acorn.tokenizer(text, {
      ecmaVersion: 'latest',
      onComment: (block, _text, start, end) => {
        if (!block) {
          lineComments.push([start, end])
        }
      },
    }))
    for (const [start, end] of lineComments.reverse()) {
      const comment = text.slice(start + 2, end).trim().replaceAll('*/', '* /')
      flat = `${flat.slice(0, start)}/* ${comment} */${flat.slice(end)}`
    }
  } catch {
    // Joined as written.
  }
  return flat.replace(/\s*\r?\n\s*/g, ' ')
}

/** A property's old and new source on one line, for a construct whose source cannot be shown as a diff. */
function propertyLine ({ property, previous, rendered }: WriteBackLine): string {
  return `    ${property}: ${previous === undefined ? 'not set' : oneLine(previous)} → ${oneLine(rendered)}`
}

/**
 * The per-construct diffs of the code a write-back changes: per construct,
 * the diff of its source, then what a diff cannot say (a property that
 * replaces an edit the code had made too, and a line's own note). `done`
 * decides the tense of the first note.
 */
function constructDiffs ({ writeBack, project }: WriteBackOutputInput, done: boolean): string[] {
  const { applied, constructs, imports } = writeBack
  const output: string[] = []
  constructs.forEach(construct => {
    const lines = applied.filter(line => line.file === construct.file && sameResource(line, construct))
    output.push(header(MARKER.update, construct, construct.file, project))
    // The imports the write-back added sit at the top of the file, outside
    // every construct's source, so each construct of the file shows them
    // first, as a hunk of their own.
    const imported = imports.find(entry => entry.file === construct.file)
    const importDiff = imported === undefined ? [] : diffLines(imported.before, imported.after) ?? []
    // The construct's first line (`new MaintenanceWindow('weekly', {`) says
    // which call the changes are in, so it is shown even far from them, a
    // gap after the last change says when the construct goes on past it, and
    // no hunk opens with the closing bracket of a property it leaves out.
    const diff = diffLines(construct.before, construct.after, {
      pairProperties: true, keepFirstLine: true, gapAtEnd: true, openOnContent: true,
    }) ?? []
    // A diff opens with a hunk boundary, which is shown as the gap between
    // two hunks, so the first one is left out.
    output.push(...[...importDiff, ...diff].slice(1).map(line => `  ${styled(line)}`.trimEnd()))
    if (diff.length === 0) {
      // Too long to diff, which a construct's own source never is in
      // practice: the properties are listed with their values instead.
      output.push(...lines.map(propertyLine))
    }
    const replaced = done ? 'replaced a local edit' : 'replaces a local edit'
    for (const line of lines.filter(line => line.replacesLocalEdit)) {
      output.push(`  ${styled({ kind: 'note', text: `${line.property}: ${replaced}` })}`)
    }
    for (const line of lines.filter(line => line.note !== undefined)) {
      output.push(`  ${styled({ kind: 'note', text: `${line.property}: ${line.note}` })}`)
    }
    output.push('')
  })
  return output
}

/** How many properties in how many files a write-back changes. */
export function writeBackExtent ({ applied, files }: WriteBackPlan): string {
  return `${counted(applied.length, 'property', 'properties')} in ${counted(files.length, 'file', 'files')}`
}

/**
 * The block for the code that was updated: per construct, the diff of its
 * source as it was against as it is now.
 */
export function formatWriteBackUpdated (input: WriteBackOutputInput): string {
  return [
    `${chalk.bold('Updated your code')} ${chalk.dim('·')} ${writeBackExtent(input.writeBack)}`,
    '',
    ...constructDiffs(input, true),
  ].join('\n')
}

export interface WriteBackPreviewInput extends WriteBackOutputInput {
  accountName: string
  /**
   * What the write-back is part of, as the heading and the legend name it:
   * `checkly pull` by default, or the code update `checkly deploy` offers
   * when Checkly holds changes the code does not.
   */
  command?: 'pull' | 'deploy'
}

/**
 * The block for code a write-back is about to update, which `checkly pull`
 * shows before it asks: per construct, the diff of its source as it is now
 * against as the write-back leaves it. Oriented like a pull, the reverse of
 * the deploy plan: `-` is the code, `+` is the value from Checkly that
 * replaces it. The legend says so once, under the heading.
 */
export function formatWriteBackPreview (input: WriteBackPreviewInput): string {
  const { project, accountName, writeBack, command = 'pull' } = input
  const [title, by] = command === 'pull' ? ['Pull preview', 'this pull'] : ['Code update preview', 'this update']
  const sides: Array<[string, string, string]> = [
    [MARKER.delete, 'in your code', `replaced or removed by ${by}`],
    [MARKER.create, 'in Checkly', `written to your code by ${by}`],
  ]
  const width = Math.max(...sides.map(([, label]) => label.length))
  return [
    `${chalk.bold(title)} ${chalk.dim('·')} ${project.name} ${chalk.dim('←')} account ${chalk.bold(accountName)}`,
    '',
    `${writeBackExtent(writeBack)} to update`,
    ...sides.map(([marker, label, meaning]) => `  ${marker} ${chalk.dim(`${label.padEnd(width)}   ${meaning}`)}`),
    '',
    ...constructDiffs(input, false),
  ].join('\n')
}

/**
 * One line per property a write-back is about to change, with its old and
 * new source: the machine-readable `changes` of `checkly pull`, which an
 * agent reads instead of the rendered diff.
 */
export function writeBackChangeLines ({ writeBack, project }: Omit<WriteBackOutputInput, 'cwd'>): string[] {
  return writeBack.applied.map(line => {
    const name = constructName(line, project)
    const previous = line.previous === undefined ? 'not set' : oneLine(line.previous)
    return `Update ${name} ${line.logicalId} ${line.property} in ${pathToPosix(line.file)}: `
      + `${previous} → ${oneLine(line.rendered)}${line.replacesLocalEdit ? ' (replaces a local edit)' : ''}`
      + (line.note === undefined ? '' : ` (${line.note})`)
  })
}

/** One line per change a write-back cannot make, with the reason: the counterpart of {@link writeBackChangeLines}. */
export function writeBackSkipLines ({ writeBack, project }: Omit<WriteBackOutputInput, 'cwd'>): string[] {
  return writeBack.skipped.map(skip => {
    const property = skip.property === undefined ? '' : ` ${propertyName(skip.property)}`
    return `Not updated ${constructName(skip, project)} ${skip.logicalId}${property}: ${skip.reason}`
  })
}

/**
 * A skipped property as the reader's code names it. A change refused before
 * it was matched to a construct property is known by the path Checkly reports
 * (`/runParallel`), which is shown dotted like the others.
 */
function propertyName (property: string): string {
  if (!property.startsWith('/')) {
    return property
  }
  try {
    return pointerSegments(property).join('.')
  } catch {
    return property
  }
}

/**
 * The block for what was not written: per resource, each property with the
 * reason, or the reason alone when it is about the whole resource.
 */
export function formatWriteBackSkipped ({ writeBack, project, cwd }: WriteBackOutputInput): string {
  const groups: { resource: WriteBackSkip, skips: WriteBackSkip[] }[] = []
  for (const skip of writeBack.skipped) {
    const group = groups.find(candidate => sameResource(candidate.resource, skip))
    if (group === undefined) {
      groups.push({ resource: skip, skips: [skip] })
    } else {
      group.skips.push(skip)
    }
  }
  const output: string[] = [`${chalk.bold('Not updated')} ${chalk.dim('·')} edit these by hand`, '']
  for (const { resource, skips } of groups) {
    const declaredIn = project.data[resource.type as keyof ProjectData]?.[resource.logicalId]?.checkFileAbsolutePath
    const file = declaredIn === undefined ? undefined : path.relative(cwd, declaredIn)
    output.push(header(MARKER.warn, resource, file, project))
    const rows = skips.map(({ property, reason }) =>
      ({ property: property === undefined ? undefined : propertyName(property), reason }))
    const width = Math.max(0, ...rows.map(row => visWidth(row.property ?? '')))
    for (const { property, reason } of rows) {
      output.push(property === undefined
        ? `    ${reason}`
        : `    ${padColumn(property, width)}  ${chalk.dim(reason)}`)
    }
    output.push('')
  }
  return output.join('\n')
}
