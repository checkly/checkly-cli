import { stripVTControlCharacters } from 'node:util'

import { describe, expect, it } from 'vitest'

import { formatCommandSuggestion, suggestCommand, type KnownCommand } from '../command-suggestion.js'

const takesId = { args: { id: {} } }

const commands: KnownCommand[] = [
  { id: 'api', args: { endpoint: {} } },
  { id: 'baseCommand', hidden: true },
  { id: 'deploy' },
  { id: 'destroy' },
  { id: 'help' },
  { id: 'init' },
  { id: 'login' },
  { id: 'logout' },
  { id: 'members', hiddenAliases: ['account members'] },
  { id: 'members:delete', args: { member: {} }, hiddenAliases: ['account members delete'] },
  { id: 'pull' },
  { id: 'runtimes' },
  { id: 'skills', args: { action: {} } },
  { id: 'skills:install' },
  { id: 'test', strict: false },
  { id: 'trigger' },
  { id: 'account:plan' },
  { id: 'account:usage:summary' },
  { id: 'account:usage:terms' },
  { id: 'checks:get', ...takesId },
  { id: 'checks:list' },
  { id: 'checks:stats', strict: false },
  { id: 'debug:parse-file', hidden: true },
  { id: 'env:add' },
  { id: 'env:ls' },
  { id: 'status-pages:list' },
]

const suggest = (typed: string) => suggestCommand(typed.split(' '), commands)

describe('suggestCommand', () => {
  it.each([
    ['check list', 'checks list'],
    ['check:list', 'checks list'],
    ['status-page list', 'status-pages list'],
    ['skill configure', 'skills configure'],
    ['deploi', 'deploy'],
    ['destory', 'destroy'],
    ['runtime', 'runtimes'],
    ['tets', 'test'],
    ['member', 'members'],
  ])('corrects the first word of %s', (typed, command) => {
    expect(suggest(typed)).toEqual({ command })
  })

  // Without them, the suggested command could do more than the typed one.
  it.each([
    ['depoy --preview', 'deploy --preview'],
    ['triger --tags prod', 'trigger --tags prod'],
    ['tests foo.check.ts --record', 'test foo.check.ts --record'],
    ['check get some:id --output json', 'checks get some:id --output json'],
    ['check:get some-id', 'checks get some-id'],
  ])('keeps the arguments and flags of %s', (typed, command) => {
    expect(suggest(typed)).toEqual({ command })
  })

  it('quotes a kept argument for the shell', () => {
    expect(suggestCommand(['tets', 'my check.ts'], commands)).toEqual({ command: `test 'my check.ts'` })
  })

  it.each([
    ['help checks', 'checks --help'],
    ['help check', 'checks --help'],
    ['help checks list', 'checks list --help'],
    ['help env list', 'env --help'],
    ['help deploy', 'deploy --help'],
  ])('turns %s into the help flag', (typed, command) => {
    expect(suggest(typed)).toEqual({ command })
  })

  it.each([
    ['env list', 'env', ['env add', 'env ls']],
    ['envs remove KEY', 'env', ['env add', 'env ls']],
    // One letter from `checks stats`, but a different question.
    ['checks status', 'checks', ['checks get', 'checks list', 'checks stats']],
    ['check', 'checks', ['checks get', 'checks list', 'checks stats']],
    ['members list', 'members', ['members', 'members delete']],
    ['account members list', 'members', ['members', 'members delete']],
    ['account usage total', 'account usage', ['account usage summary', 'account usage terms']],
  ])('lists the commands of the topic for %s', (typed, topic, topicCommands) => {
    expect(suggest(typed)).toEqual({ topic, commands: topicCommands })
  })

  it.each([
    ['trigger one.check.ts', 'trigger --help'],
    ['deploy production', 'deploy --help'],
    ['check list Homepage', 'checks list --help'],
  ])('points to the help when %s passes arguments the command does not take', (typed, command) => {
    expect(suggest(typed)).toEqual({ command })
  })

  it.each([
    'asdasdassad',
    'run',
    'list',
    'init-project',
    'app',
    'text',
    'poll',
    'undeploy',
    'logs',
    'baseCommands',
    'debug',
    'debug parse-file',
    'help nonsense',
    'help',
    '--unknown check',
    '',
    ':',
  ])('says nothing for %j', typed => {
    expect(suggest(typed)).toBeUndefined()
  })

  it('says nothing when two commands are equally close', () => {
    expect(suggestCommand(['logit'], [{ id: 'logia' }, { id: 'logib' }])).toBeUndefined()
  })
})

describe('formatCommandSuggestion', () => {
  const lines = (typed: string) =>
    formatCommandSuggestion(typed.split(' '), { bin: 'checkly', commands }).map(line => stripVTControlCharacters(line))

  it('prints one command, a topic\'s commands, or nothing', () => {
    expect(lines('check list')).toEqual(['Did you mean: checkly checks list'])
    expect(lines('env list')).toEqual(['Commands under checkly env:', '  checkly env add', '  checkly env ls'])
    expect(lines('asdasdassad')).toEqual([])
  })
})
