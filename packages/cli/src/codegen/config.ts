import { Context } from '../constructs/internal/codegen/index.js'
import { Program } from '../sourcegen/index.js'
import { generateChecklyConfig } from '../services/checkly-config-codegen.js'
import type { GeneratedConstructFile } from './generate.js'

/** What `generateChecklyConfigFile` writes into a new project's config. */
export interface GenerateChecklyConfigInput {
  projectName: string
  logicalId: string
  /**
   * The glob or globs of the files that declare constructs, relative to the
   * config file. Absent, the config sets none and the CLI's default applies.
   */
  checkMatch?: string | string[]
}

/** The path `generateChecklyConfigFile` writes the config to. */
const CHECKLY_CONFIG_PATH = 'checkly.config.ts'

/**
 * Generates the `checkly.config.ts` of a new project, as `checkly import`
 * writes one: its name, its logical ID and, when given, where its construct
 * files are (`checks.checkMatch`). Nothing else is set, so every check
 * default is the CLI's own. The path is `checkly.config.ts`, relative to the
 * project root.
 *
 * @experimental See the `checkly/codegen` entry: intended for Checkly's own
 * services, and not covered by semver guarantees until stated otherwise.
 */
export function generateChecklyConfigFile (input: GenerateChecklyConfigInput): GeneratedConstructFile {
  const { projectName, logicalId, checkMatch } = input
  const program = new Program({
    rootDirectory: '.',
    constructFileSuffix: '.check',
    specFileSuffix: '.spec',
    language: 'typescript',
  })
  generateChecklyConfig(program, new Context(), {
    projectName,
    logicalId,
    checks: checkMatch === undefined ? undefined : { checkMatch },
  }, CHECKLY_CONFIG_PATH)
  const [file] = program.render()
  return { path: CHECKLY_CONFIG_PATH, content: file.content.toString() }
}
