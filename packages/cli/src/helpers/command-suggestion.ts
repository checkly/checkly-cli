import chalk from 'chalk'

import { shellJoin } from '../services/shell.js'

export interface KnownCommand {
  id: string
  aliases?: string[]
  hiddenAliases?: string[]
  hidden?: boolean
  strict?: boolean
  args?: Record<string, unknown>
}

/**
 * What to run instead of an unknown command: one command, or every command of
 * a topic when the topic is known and the rest of the guess is not.
 */
export type CommandSuggestion = { command: string } | { topic: string, commands: string[] }

/**
 * Finds what `typed`, the arguments of an unknown command (`check list`), was
 * meant to be.
 *
 * Only a typo or a singular for a plural in the first word is corrected. A
 * wrong word after a known topic lists the topic's commands instead of picking
 * one: `checks status` is one letter away from `checks stats` and means
 * something else. Without a close match there is no suggestion, because a wrong
 * one costs more than none.
 */
export function suggestCommand (typed: string[], knownCommands: KnownCommand[]): CommandSuggestion | undefined {
  // `check:list` works like `check list`.
  const words = [...(typed[0] ?? '').split(':'), ...typed.slice(1)].filter(Boolean)

  const wantsHelp = words[0] === 'help'
  if (wantsHelp) {
    words.shift()
  }
  if (words.length === 0) {
    return
  }

  const known = knownCommands.filter(({ hidden }) => !hidden)
  const ids = known.map(({ id }) => id)
  const aliases = new Map(known.flatMap(({ id, aliases = [], hiddenAliases = [] }) =>
    [...aliases, ...hiddenAliases].map(alias => [alias.replaceAll(' ', ':'), id])))
  const paths = [...ids, ...aliases.keys()]

  const first = closestWord(words[0], [...new Set(paths.map(path => path.split(':')[0]))])
  if (first === undefined) {
    return
  }

  // Follow the words as far as they lead to a known command or topic.
  let path = first
  let rest = words.slice(1)
  while (rest.length > 0 && paths.some(known => isAtOrBelow(known, `${path}:${rest[0]}`))) {
    path = `${path}:${rest[0]}`
    rest = rest.slice(1)
  }
  if (!ids.some(id => isAtOrBelow(id, path))) {
    path = aliases.get(path) ?? path
  }

  if (wantsHelp) {
    return { command: `${toWords(path)} --help` }
  }

  const command = known.find(({ id }) => id === path)
  const takesArgs = command?.strict === false || Object.keys(command?.args ?? {}).length > 0
  const onlyFlagsLeft = rest.length === 0 || rest[0].startsWith('-')

  if (command && (onlyFlagsLeft || takesArgs)) {
    // Keep what was typed after the command: without its filters, or without
    // `--preview`, the command can do more than was asked for.
    return { command: [toWords(path), shellJoin(rest)].filter(Boolean).join(' ') }
  }

  const commands = ids.filter(id => isAtOrBelow(id, path)).sort()
  if (commands.length > 1 || !command) {
    return { topic: toWords(path), commands: commands.map(toWords) }
  }

  // The command exists but takes no arguments. Dropping them can do more than
  // was asked for (`trigger one.check.ts` would become a run of every check),
  // so point to what it accepts.
  return { command: `${toWords(path)} --help` }
}

/** The suggestion as lines to print, none when there is no close match. */
export function formatCommandSuggestion (
  typed: string[],
  { bin, commands }: { bin: string, commands: KnownCommand[] },
): string[] {
  const suggestion = suggestCommand(typed, commands)
  if (!suggestion) {
    return []
  }

  if ('command' in suggestion) {
    return [`Did you mean: ${chalk.cyan.bold(`${bin} ${suggestion.command}`)}`]
  }

  return [
    `Commands under ${bin} ${suggestion.topic}:`,
    ...suggestion.commands.map(command => `  ${chalk.cyan.bold(`${bin} ${command}`)}`),
  ]
}

function isAtOrBelow (id: string, path: string): boolean {
  return id === path || id.startsWith(`${path}:`)
}

function toWords (id: string): string {
  return id.replaceAll(':', ' ')
}

/** The word itself, or the only one that is a small typo away from it. */
function closestWord (word: string, candidates: string[]): string | undefined {
  if (candidates.includes(word)) {
    return word
  }

  const matches = candidates
    // A different first letter is often a different word: `undeploy` is not `deploy`.
    .filter(candidate => candidate[0] === word[0])
    .map(candidate => ({ candidate, distance: editDistance(word, candidate) }))
    // One edit per four letters, at most two: `lst` may be `list`, `app` is not `api`.
    .filter(({ candidate, distance }) =>
      distance <= Math.min(2, Math.floor(Math.max(word.length, candidate.length) / 4)))
    .sort((a, b) => a.distance - b.distance)

  if (matches.length > 1 && matches[0].distance === matches[1].distance) {
    return
  }

  return matches[0]?.candidate
}

/** Letters to insert, delete, replace, or swap with their neighbour to get from `a` to `b`. */
function editDistance (a: string, b: string): number {
  // In a word this short, another letter is mostly another word: `text` is not `test`.
  const replacement = Math.max(a.length, b.length) <= 4 ? 2 : 1
  const rows = [Array.from({ length: b.length + 1 }, (_, j) => j)]
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : replacement
      row[j] = Math.min(rows[i - 1][j] + 1, row[j - 1] + 1, rows[i - 1][j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        row[j] = Math.min(row[j], rows[i - 2][j - 2] + 1)
      }
    }
    rows.push(row)
  }
  return rows[a.length][b.length]
}
