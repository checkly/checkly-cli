import { Flags } from '@oclif/core'
import { InvalidInputError } from './invalid-input-error.js'

export interface FlagAlias {
  alias: string
  flag: string
}

export function normalizeFlagAliases (argv: string[], aliases: FlagAlias[]): string[] {
  if (aliases.length === 0) {
    return [...argv]
  }

  const flagByAlias = new Map(aliases.map(({ alias, flag }) => [alias, flag]))
  const passthroughIndex = argv.indexOf('--')
  const argsToNormalize = passthroughIndex === -1 ? argv : argv.slice(0, passthroughIndex)
  const passthroughArgs = passthroughIndex === -1 ? [] : argv.slice(passthroughIndex)

  return [
    ...argsToNormalize.map(arg => {
      const match = arg.match(/^(-[a-z0-9-]+)(?:=(.*))?$/i)
      const alias = match?.[1]
      const flag = alias ? flagByAlias.get(alias) : undefined

      if (!flag) {
        return arg
      }

      const value = match?.[2]
      return value === undefined ? flag : `${flag}=${value}`
    }),
    ...passthroughArgs,
  ]
}

export function outputFlag (opts: { default: string, options?: string[], description?: string }) {
  return Flags.string({
    char: 'o',
    description: opts.description ?? 'Output format.',
    options: opts.options ?? [opts.default, 'json', 'md'],
    default: opts.default,
  })
}

export function forceFlag () {
  return Flags.boolean({
    char: 'f',
    description: 'Skip confirmation prompt.',
    default: false,
  })
}

export function dryRunFlag () {
  return Flags.boolean({
    description: 'Preview what would happen without executing.',
    default: false,
  })
}

export function planIdFlag () {
  return Flags.string({
    description: 'Target a specific import plan by ID, skipping interactive plan selection.',
  })
}

/**
 * A non-negative whole number, or `auto` for "let Checkly decide". Flags that
 * take one have no numeric default on purpose: the backend owns the default
 * and the maximum.
 */
export function parseAutoOrWholeNumber (input: string): number | 'auto' {
  if (input === 'auto') {
    return 'auto'
  }
  if (!/^\d+$/.test(input)) {
    throw new InvalidInputError(`Expected a non-negative whole number or "auto", got "${input}".`)
  }
  return Number(input)
}

export const autoOrWholeNumberFlag = Flags.custom<number | 'auto'>({
  parse: input => Promise.resolve(parseAutoOrWholeNumber(input)),
})
