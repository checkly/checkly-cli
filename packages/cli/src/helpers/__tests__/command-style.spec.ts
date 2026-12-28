import { describe, expect, it, vi, afterEach } from 'vitest'
import { ux } from '@oclif/core'

import { CommandStyle } from '../command-style.js'
import { NotFoundError, ServerError } from '../../rest/errors.js'

function createStyle (hint: string | undefined, outputFormat?: string) {
  const command = {
    log: vi.fn(),
    logToStderr: vi.fn(),
    notFoundHint: vi.fn(() => hint),
    searchedAccount: vi.fn(() => hint ? { id: 'acc-1', name: 'Acme' } : undefined),
  }
  const style = new CommandStyle(command as any)
  style.outputFormat = outputFormat
  const lines = () => command.log.mock.calls.map(([line]) => String(line ?? ''))
  const errLines = () => command.logToStderr.mock.calls.map(([line]) => String(line ?? ''))
  return { style, command, lines, errLines }
}

const notFound = () => new NotFoundError({ statusCode: 404, error: 'Not Found', message: 'No such test session.' })

describe('CommandStyle.longError', () => {
  it('adds the command\'s hint to an error saying a resource was not found', () => {
    const { style, errLines } = createStyle('Searched account "Acme" (acc-1).')
    style.longError('Failed to get test session details.', notFound())

    expect(errLines().join('\n')).toContain('No such test session.')
    expect(errLines().join('\n')).toContain('  Searched account "Acme" (acc-1).')
  })

  it('reports the hint and the searched account as their own JSON fields', () => {
    const { style, lines } = createStyle('Searched account "Acme" (acc-1).', 'json')
    style.longError('Failed to get test session details.', notFound())

    expect(lines().map(line => JSON.parse(line))).toEqual([{
      error: 'Failed to get test session details.',
      detail: 'No such test session.',
      hint: 'Searched account "Acme" (acc-1).',
      searchedAccount: { id: 'acc-1', name: 'Acme' },
    }])
  })

  it('leaves both fields out without a hint', () => {
    const { style, lines } = createStyle(undefined, 'json')
    style.longError('Failed to get test session details.', notFound())

    expect(lines().map(line => JSON.parse(line))).toEqual([{
      error: 'Failed to get test session details.',
      detail: 'No such test session.',
    }])
  })

  it('prefers a given hint, and keeps a command in it on one line', () => {
    const command = `npx checkly checks list --search '${'long name '.repeat(12)}'`
    const { style, errLines } = createStyle('Searched account "Acme" (acc-1).')
    style.longError('Failed to get check details.', notFound(), { hint: `To find the ID, run:\n${command}` })

    expect(errLines().join('\n')).toContain(`  To find the ID, run:\n  ${command}`)
    expect(errLines().join('\n')).not.toContain('Searched account')
  })

  it('adds a given hint to the JSON envelope without the searched account', () => {
    const { style, lines } = createStyle('Searched account "Acme" (acc-1).', 'json')
    style.longError('Failed to get check details.', notFound(), { hint: 'Search by name.' })

    expect(lines().map(line => JSON.parse(line))).toEqual([{
      error: 'Failed to get check details.',
      detail: 'No such test session.',
      hint: 'Search by name.',
    }])
  })

  it('adds a given code to the JSON envelope', () => {
    const { style, lines } = createStyle(undefined, 'json')
    style.longError('Rocky AI is disabled for this account.', 'Enable it.', { code: 'ERR_ROCKY_AI_DISABLED' })

    expect(lines()).toEqual([JSON.stringify({
      error: 'Rocky AI is disabled for this account.',
      detail: 'Enable it.',
      code: 'ERR_ROCKY_AI_DISABLED',
    })])
  })

  it('keeps a given code out of human output', () => {
    const { style, errLines } = createStyle(undefined)
    style.longError('Rocky AI is disabled for this account.', 'Enable it.', { code: 'ERR_ROCKY_AI_DISABLED' })

    expect(errLines().join('\n')).toContain('Enable it.')
    expect(errLines().join('\n')).not.toContain('ERR_ROCKY_AI_DISABLED')
  })

  it('leaves other errors as they are', () => {
    const { style, errLines } = createStyle('Searched account "Acme" (acc-1).')
    style.longError('Failed.', new ServerError({ statusCode: 503, error: 'Unavailable', message: 'Down' }))

    expect(errLines().join('\n')).toContain('Down')
    expect(errLines().join('\n')).not.toContain('Searched account')
  })
})

describe('CommandStyle output streams', () => {
  // Mocked implementations: a real oclif spinner would write to the test
  // runner's stderr.
  const startSpy = vi.spyOn(ux.action, 'start').mockImplementation(() => {})
  const stopSpy = vi.spyOn(ux.action, 'stop').mockImplementation(() => {})

  afterEach(() => {
    startSpy.mockClear()
    stopSpy.mockClear()
  })

  it('renders the spinner and its separator line on stderr, not stdout', () => {
    const { style, command } = createStyle(undefined)

    style.actionStart('Parsing your project')
    expect(startSpy).toHaveBeenCalledWith('Parsing your project')
    expect(startSpy).not.toHaveBeenCalledWith('Parsing your project', undefined, { stdout: true })

    style.actionSuccess()
    expect(stopSpy).toHaveBeenCalledWith('✅')

    style.actionStart('Deploying project')
    style.actionFailure()
    expect(stopSpy).toHaveBeenCalledWith('❌')

    // The blank separator line follows the spinner to stderr.
    expect(command.logToStderr).toHaveBeenCalled()
    expect(command.log).not.toHaveBeenCalled()
  })

  it('prints warnings to stderr only', () => {
    const { style, command, lines, errLines } = createStyle(undefined)

    style.longWarning('Checkly skill is out of date', 'Re-install to update.')
    style.shortWarning('No Checkly config file found')

    const stderr = errLines().join('\n')
    expect(stderr).toContain('Checkly skill is out of date')
    expect(stderr).toContain('Re-install to update.')
    expect(stderr).toContain('No Checkly config file found')
    expect(lines()).toEqual([])
    expect(command.log).not.toHaveBeenCalled()
  })

  it('prints human-readable errors, info, comments, and step milestones to stderr only', () => {
    const { style, command, errLines } = createStyle(undefined)

    style.longError('Failed to deploy', 'Boom')
    style.shortError('Your Checkly configuration file is not valid.')
    style.fatal('Import failed.')
    style.longInfo('Some checks were not scheduled', 'Details.')
    style.shortInfo('Creating a checkly config file.')
    style.comment('A comment.')
    style.stepSuccess('Found existing package.json')

    const stderr = errLines().join('\n')
    for (const text of [
      'Failed to deploy', 'Boom', 'Your Checkly configuration file is not valid.', 'Import failed.',
      'Some checks were not scheduled', 'Details.', 'Creating a checkly config file.', 'A comment.',
      'Found existing package.json',
    ]) {
      expect(stderr).toContain(text)
    }
    expect(command.log).not.toHaveBeenCalled()
  })

  it('prints success messages, a mutation\'s result, to stdout', () => {
    const { style, command, lines } = createStyle(undefined)

    style.shortSuccess('Environment variable "FOO" deleted.')
    style.longSuccess('Your import plan has been created!', 'Details.')

    expect(lines().join('\n')).toContain('Environment variable "FOO" deleted.')
    expect(lines().join('\n')).toContain('Your import plan has been created!')
    expect(command.logToStderr).not.toHaveBeenCalled()
  })

  it('keeps JSON error documents on stdout', () => {
    const { style, lines } = createStyle(undefined, 'json')

    style.shortError('Your Checkly configuration file is not valid.')

    expect(lines().map(line => JSON.parse(line))).toEqual([{
      error: 'Your Checkly configuration file is not valid.',
    }])
  })
})
