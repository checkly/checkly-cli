import * as path from 'path'
import * as api from '../../rest/api.js'
import type { EnvironmentVariable } from '../../rest/environment-variables.js'
import { Flags, Args } from '@oclif/core'
import { parse } from 'dotenv'
import { AuthCommand } from '../authCommand.js'
import { dotenvValue, escapeValue } from '../../services/util.js'
import * as fs from 'fs/promises'
import { prompt } from '../../helpers/prompts.js'

const CONTENTS_PREFIX = '# Created by Checkly CLI\n'
const CONTENTS_ENV_VARS = '# Environment variables\n'
const CONTENTS_SECRET_VARS = '# Secret variables\n'

export default class EnvPull extends AuthCommand {
  static hidden = false
  static readOnly = true
  static idempotent = true
  static description = 'Pull Checkly environment variables via "checkly env pull <filename>".'

  static flags = {
    force: Flags.boolean({
      char: 'f',
      description: 'Force to overwrite existing file.',
      default: false,
    }),
  }

  static args = {
    filename: Args.string({
      name: 'filename',
      required: false,
      description: 'Filename of the generated file.',
      default: '.env',
    }),
  }

  async run (): Promise<void> {
    const { flags, args } = await this.parse(EnvPull)
    const { force } = flags

    const filepath = path.resolve(args.filename)
    const filename = path.basename(filepath)
    const { data: environmentVariables } = await api.environmentVariables.getAll()

    // The API returns no value for a secret, or for a locked variable the
    // caller may not read.
    const toLine = ({ key, value }: EnvironmentVariable): string =>
      `${key}=${dotenvValue(value ?? '') ?? escapeValue(value)}`

    // create an file in current directory and save the env vars there
    let fileContent = CONTENTS_PREFIX
    fileContent += CONTENTS_ENV_VARS
    fileContent += environmentVariables
      .filter(({ secret }) => !secret)
      .map(toLine).join('\n') + '\n'
    fileContent += CONTENTS_SECRET_VARS
    fileContent += environmentVariables
      .filter(({ secret }) => secret)
      .map(toLine).join('\n') + '\n'

    // wx will cause the write to fail if the file already exists
    // https://nodejs.org/api/fs.html#file-system-flags
    const flag = force ? 'w' : 'wx'
    try {
      await fs.writeFile(filepath, fileContent, { flag })
    } catch (err: any) {
      // By catching EEXIST rather than checking fs.existsSync,
      // we avoid a race condition when a file is created between writing and checking
      if (err.code === 'EEXIST') {
        const { confirm } = await prompt({
          name: 'confirm',
          type: 'confirm',
          message: `Found existing file ${filename}. Do you want to overwrite?`,
        })
        if (!confirm) {
          this.logToStderr('Cancelled. No changes made.')
          return
        }
        await fs.writeFile(filepath, fileContent)
      } else {
        this.style.longError('Your environment variables could not be written.', err)
        this.exit(1)
      }
    }
    // Read the whole file back: a value that can't be written exactly can also
    // change how the lines after it are read.
    const written = parse(fileContent)
    const inexact = environmentVariables
      .filter(({ key, value }) => written[key] !== (value ?? ''))
      .map(({ key }) => key)
    if (inexact.length > 0) {
      this.style.longWarning(
        `Some values can't be written to a dotenv file exactly.`,
        `Check these in ${filename}: ${inexact.join(', ')}`,
      )
    }
    this.log(`Success! Environment variables written to ${filename}.`)
  }
}
