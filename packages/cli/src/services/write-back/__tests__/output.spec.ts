import path from 'node:path'

import { beforeEach, describe, expect, it } from 'vitest'

import { ApiCheck } from '../../../constructs/api-check.js'
import { CheckGroupV2 } from '../../../constructs/check-group-v2.js'
import { Project } from '../../../constructs/project.js'
import { Session } from '../../../constructs/session.js'
import {
  formatWriteBackPreview, formatWriteBackSkipped, formatWriteBackUpdated, writeBackChangeLines, writeBackSkipLines,
} from '../output.js'
import type { WriteBackPlan } from '../plan.js'

/**
 * What `checkly deploy` prints after writing the changes made in Checkly into
 * the code (`output.ts`). Asserted without colour, which chalk drops under a
 * test runner anyway.
 */

// eslint-disable-next-line no-control-regex
const uncoloured = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, '')

const cwd = path.resolve('/home/user/repo')

let project: Project

const empty: WriteBackPlan = { files: [], applied: [], constructs: [], skipped: [], imports: [] }

beforeEach(() => {
  Session.reset()
  Session.project = new Project('proj', { name: 'Website' })
  project = Session.project
  Session.checkFileAbsolutePath = path.join(cwd, 'src', 'groups.ts')
  new CheckGroupV2('grp', { name: 'Website Group' })
  Session.checkFileAbsolutePath = path.join(cwd, 'src', 'api.check.ts')
  new ApiCheck('api', { name: 'API', request: { url: 'https://example.com', method: 'GET' } })
  Session.checkFileAbsolutePath = undefined
})

describe('formatWriteBackUpdated', () => {
  it('prints each construct under the plan\'s header, as a diff of its source', () => {
    // The file as the platform spells it; the header shows it with forward
    // slashes everywhere, as the plan does.
    const file = path.join('src', 'api.check.ts')
    const writeBack: WriteBackPlan = {
      ...empty,
      files: [{ path: path.join(cwd, 'src', 'api.check.ts'), text: '', original: '' }],
      applied: [
        { file, type: 'check', logicalId: 'api', property: 'frequency', previous: 'Frequency.EVERY_5M', rendered: 'Frequency.EVERY_2M', replacesLocalEdit: false },
        { file, type: 'check', logicalId: 'api', property: 'degradedResponseTime', previous: '5000', rendered: '3500', replacesLocalEdit: false },
      ],
      constructs: [{
        file,
        type: 'check',
        logicalId: 'api',
        before: 'new ApiCheck(\'api\', {\n  frequency: Frequency.EVERY_5M,\n  degradedResponseTime: 5000,\n})',
        after: 'new ApiCheck(\'api\', {\n  frequency: Frequency.EVERY_2M,\n  degradedResponseTime: 3500,\n})',
      }],
    }
    expect(uncoloured(formatWriteBackUpdated({ writeBack, project, cwd }))).toBe([
      'Updated your code · 2 properties in 1 file',
      '',
      '~ ApiCheck api  src/api.check.ts',
      '    new ApiCheck(\'api\', {',
      // Each property's old line sits directly above its new one.
      '  -   frequency: Frequency.EVERY_5M,',
      '  +   frequency: Frequency.EVERY_2M,',
      '  -   degradedResponseTime: 5000,',
      '  +   degradedResponseTime: 3500,',
      '    })',
      '',
    ].join('\n'))
  })

  it('shows a change inside a multi-line helper call in its surrounding lines, and a gap between distant changes', () => {
    const filler = Array.from({ length: 8 }, (_, index) => `  tag${index}: true,`)
    const source = (name: string, retries: number) => [
      'new ApiCheck(\'api\', {',
      `  name: '${name}',`,
      ...filler,
      '  retryStrategy: RetryStrategyBuilder.fixedStrategy({',
      '    baseBackoffSeconds: 60,',
      `    maxRetries: ${retries},`,
      '    sameRegion: true,',
      '  }),',
      '})',
    ].join('\n')
    const writeBack: WriteBackPlan = {
      ...empty,
      files: [{ path: path.join(cwd, 'src', 'api.check.ts'), text: '', original: '' }],
      applied: [
        { file: 'src/api.check.ts', type: 'check', logicalId: 'api', property: 'name', previous: '\'API\'', rendered: '\'API v2\'', replacesLocalEdit: false },
        { file: 'src/api.check.ts', type: 'check', logicalId: 'api', property: 'retryStrategy', previous: '…', rendered: '…', replacesLocalEdit: true },
        {
          file: 'src/api.check.ts', type: 'check', logicalId: 'api', property: 'alertChannels', previous: '…', rendered: '…',
          replacesLocalEdit: false, note: 'email was switched off in Checkly',
        },
      ],
      constructs: [{ file: 'src/api.check.ts', type: 'check', logicalId: 'api', before: source('API', 2), after: source('API v2', 3) }],
      imports: [{
        file: 'src/api.check.ts',
        before: 'import { ApiCheck } from \'checkly/constructs\'',
        after: 'import { ApiCheck, RetryStrategyBuilder } from \'checkly/constructs\'',
      }],
    }
    const text = uncoloured(formatWriteBackUpdated({ writeBack, project, cwd }))
    expect(text).toContain([
      '  -   name: \'API\',',
      '  +   name: \'API v2\',',
    ].join('\n'))
    expect(text).toContain([
      '      tag2: true,',
      // The gap sits where the plan prints it.
      '    ⋯',
      '      tag7: true,',
      '      retryStrategy: RetryStrategyBuilder.fixedStrategy({',
      '        baseBackoffSeconds: 60,',
      '  -     maxRetries: 2,',
      '  +     maxRetries: 3,',
      '        sameRegion: true,',
      '      }),',
      '    })',
      // What a diff cannot say follows it.
      '  ~ retryStrategy: replaced a local edit',
      '  ~ alertChannels: email was switched off in Checkly',
      '',
    ].join('\n'))
    // The file's imports come first, without a gap before them, and a gap
    // separates them from the construct.
    expect(text.split('\n').slice(2, 6)).toEqual([
      '~ ApiCheck api  src/api.check.ts',
      '  - import { ApiCheck } from \'checkly/constructs\'',
      '  + import { ApiCheck, RetryStrategyBuilder } from \'checkly/constructs\'',
      '    ⋯',
    ])
    expect(text.split('\n')[6]).toBe('    new ApiCheck(\'api\', {')
  })

  it('opens each construct with its first line, even when the change is far below it', () => {
    const source = (frequency: string) => [
      'new ApiCheck(\'api\', {',
      ...Array.from({ length: 8 }, (_, index) => `  tag${index}: true,`),
      `  frequency: ${frequency},`,
      '})',
    ].join('\n')
    const writeBack: WriteBackPlan = {
      ...empty,
      files: [{ path: path.join(cwd, 'src', 'api.check.ts'), text: '', original: '' }],
      applied: [
        { file: 'src/api.check.ts', type: 'check', logicalId: 'api', property: 'frequency', previous: 'Frequency.EVERY_5M', rendered: 'Frequency.EVERY_2M', replacesLocalEdit: false },
      ],
      constructs: [{
        file: 'src/api.check.ts', type: 'check', logicalId: 'api',
        before: source('Frequency.EVERY_5M'), after: source('Frequency.EVERY_2M'),
      }],
    }
    expect(uncoloured(formatWriteBackUpdated({ writeBack, project, cwd }))).toContain([
      '~ ApiCheck api  src/api.check.ts',
      '    new ApiCheck(\'api\', {',
      '    ⋯',
      '      tag5: true,',
      '      tag6: true,',
      '      tag7: true,',
      '  -   frequency: Frequency.EVERY_5M,',
      '  +   frequency: Frequency.EVERY_2M,',
      '    })',
      '',
    ].join('\n'))
  })

  it('closes a construct diff with a gap when the construct goes on past the change', () => {
    const source = (name: string) => [
      'new ApiCheck(\'api\', {',
      `  name: '${name}',`,
      ...Array.from({ length: 6 }, (_, index) => `  tag${index}: true,`),
      '})',
    ].join('\n')
    const writeBack: WriteBackPlan = {
      ...empty,
      files: [{ path: path.join(cwd, 'src', 'api.check.ts'), text: '', original: '' }],
      applied: [
        { file: 'src/api.check.ts', type: 'check', logicalId: 'api', property: 'name', previous: '\'A\'', rendered: '\'B\'', replacesLocalEdit: false },
      ],
      constructs: [{ file: 'src/api.check.ts', type: 'check', logicalId: 'api', before: source('A'), after: source('B') }],
    }
    expect(uncoloured(formatWriteBackUpdated({ writeBack, project, cwd }))).toContain([
      '~ ApiCheck api  src/api.check.ts',
      '    new ApiCheck(\'api\', {',
      '  -   name: \'A\',',
      '  +   name: \'B\',',
      '      tag0: true,',
      '      tag1: true,',
      '      tag2: true,',
      '    ⋯',
      '',
    ].join('\n'))
  })

  it('counts files and properties in the plural, and shows a file\'s imports under each of its constructs', () => {
    new CheckGroupV2('other', { name: 'Other Group' })
    const construct = (file: string, type: string, logicalId: string) =>
      ({ file, type, logicalId, before: 'name: \'a\',', after: 'name: \'b\',' })
    const line = (file: string, type: string, logicalId: string) =>
      ({ file, type, logicalId, property: 'name', previous: '\'a\'', rendered: '\'b\'', replacesLocalEdit: false })
    const writeBack: WriteBackPlan = {
      ...empty,
      files: [
        { path: path.join(cwd, 'src', 'groups.ts'), text: '', original: '' },
        { path: path.join(cwd, 'src', 'api.check.ts'), text: '', original: '' },
      ],
      applied: [
        line('src/groups.ts', 'check-group', 'grp'),
        line('src/groups.ts', 'check-group', 'other'),
        line('src/api.check.ts', 'check', 'api'),
      ],
      constructs: [
        construct('src/groups.ts', 'check-group', 'grp'),
        construct('src/groups.ts', 'check-group', 'other'),
        construct('src/api.check.ts', 'check', 'api'),
      ],
      imports: [{
        file: 'src/groups.ts',
        before: 'import { CheckGroupV2 } from \'checkly/constructs\'',
        after: 'import { CheckGroupV2, Frequency } from \'checkly/constructs\'',
      }],
    }
    const text = uncoloured(formatWriteBackUpdated({ writeBack, project, cwd }))
    expect(text).toContain('Updated your code · 3 properties in 2 files')
    const imports = [
      '  - import { CheckGroupV2 } from \'checkly/constructs\'',
      '  + import { CheckGroupV2, Frequency } from \'checkly/constructs\'',
      '    ⋯',
    ]
    expect(text).toContain([
      '~ CheckGroupV2 grp  src/groups.ts',
      ...imports,
      '  - name: \'a\',',
      '  + name: \'b\',',
      '',
      '~ CheckGroupV2 other  src/groups.ts',
      ...imports,
      '  - name: \'a\',',
      '  + name: \'b\',',
      '',
      // A file without new imports shows none.
      '~ ApiCheck api  src/api.check.ts',
      '  - name: \'a\',',
      '  + name: \'b\',',
      '',
    ].join('\n'))
  })
  it('shows the import lines as they read before and after the edits', () => {
    const writeBack: WriteBackPlan = {
      ...empty,
      files: [{ path: path.join(cwd, 'src', 'api.check.ts'), text: '', original: '' }],
      applied: [
        { file: 'src/api.check.ts', type: 'check', logicalId: 'api', property: 'group', previous: 'null', rendered: 'backendGroup', replacesLocalEdit: false },
      ],
      constructs: [{ file: 'src/api.check.ts', type: 'check', logicalId: 'api', before: 'group: null,', after: 'group: backendGroup,' }],
      imports: [{
        file: 'src/api.check.ts',
        before: [
          'import { ApiCheck } from \'checkly/constructs\'',
          'import { main } from \'../groups\'',
        ].join('\n'),
        after: [
          'import { ApiCheck, Frequency } from \'checkly/constructs\'',
          'import { main, backendGroup } from \'../groups\'',
          'import { checkout } from \'./services.check.js\'',
        ].join('\n'),
      }],
    }
    expect(uncoloured(formatWriteBackUpdated({ writeBack, project, cwd }))).toContain([
      '~ ApiCheck api  src/api.check.ts',
      '  - import { ApiCheck } from \'checkly/constructs\'',
      '  - import { main } from \'../groups\'',
      '  + import { ApiCheck, Frequency } from \'checkly/constructs\'',
      '  + import { main, backendGroup } from \'../groups\'',
      '  + import { checkout } from \'./services.check.js\'',
      '    ⋯',
      '  - group: null,',
      '  + group: backendGroup,',
      '',
    ].join('\n'))
  })
})

describe('formatWriteBackUpdated without a diff to show', () => {
  it('lists each property with its old and new source', () => {
    const unchanged = 'new ApiCheck(\'api\', {})'
    const writeBack: WriteBackPlan = {
      ...empty,
      files: [{ path: path.join(cwd, 'src', 'api.check.ts'), text: '', original: '' }],
      applied: [
        { file: 'src/api.check.ts', type: 'check', logicalId: 'api', property: 'name', previous: '\'API\'', rendered: '\'API v2\'', replacesLocalEdit: false },
        { file: 'src/api.check.ts', type: 'check', logicalId: 'api', property: 'tags', rendered: '[\n  \'a\',\n]', replacesLocalEdit: false },
      ],
      constructs: [{ file: 'src/api.check.ts', type: 'check', logicalId: 'api', before: unchanged, after: unchanged }],
    }
    expect(uncoloured(formatWriteBackUpdated({ writeBack, project, cwd }))).toBe([
      'Updated your code · 2 properties in 1 file',
      '',
      '~ ApiCheck api  src/api.check.ts',
      '    name: \'API\' → \'API v2\'',
      // A value written over several lines is shown on one.
      '    tags: not set → [ \'a\', ]',
      '',
    ].join('\n'))
  })
})

describe('formatWriteBackSkipped', () => {
  it('groups what was not written by resource, each property with its reason', () => {
    const writeBack: WriteBackPlan = {
      ...empty,
      skipped: [
        { type: 'check-group', logicalId: 'grp', property: '/runParallel', reason: 'not a property this tool can update' },
        { type: 'check', logicalId: 'api', property: 'tags', reason: 'your code also changed it since the last deploy; merge by hand' },
        // A refused reference is recorded as the construct spells it, not as Checkly reports it.
        { type: 'check', logicalId: 'api', property: 'group', reason: 'Checkly reported two different current values' },
        { type: 'check-group', logicalId: 'grp', property: 'name', reason: 'name is the variable title, not a plain literal' },
        // A reason about the whole resource has no property.
        { type: 'check', logicalId: 'api', reason: 'src/api.check.ts: its options are not a plain object literal' },
        // A resource the project does not declare is named by its type.
        { type: 'dashboard', logicalId: 'gone', reason: 'not found in the project' },
      ],
    }
    expect(uncoloured(formatWriteBackSkipped({ writeBack, project, cwd }))).toBe([
      'Not updated · edit these by hand',
      '',
      '! CheckGroupV2 grp  src/groups.ts',
      // A path Checkly reports is shown dotted, like a property of the code.
      `    ${'runParallel'.padEnd(11)}  not a property this tool can update`,
      `    ${'name'.padEnd(11)}  name is the variable title, not a plain literal`,
      '',
      '! ApiCheck api  src/api.check.ts',
      `    ${'tags'.padEnd(5)}  your code also changed it since the last deploy; merge by hand`,
      '    group  Checkly reported two different current values',
      '    src/api.check.ts: its options are not a plain object literal',
      '',
      '! Dashboard gone',
      '    not found in the project',
      '',
    ].join('\n'))
  })
})

describe('formatWriteBackPreview', () => {
  const file = path.join('src', 'api.check.ts')
  const writeBack: WriteBackPlan = {
    ...empty,
    files: [{ path: path.join(cwd, 'src', 'api.check.ts'), text: '', original: '' }],
    applied: [
      { file, type: 'check', logicalId: 'api', property: 'name', previous: '\'API\'', rendered: '\'API renamed\'', replacesLocalEdit: true },
    ],
    constructs: [{
      file,
      type: 'check',
      logicalId: 'api',
      before: 'new ApiCheck(\'api\', {\n  name: \'API\',\n})',
      after: 'new ApiCheck(\'api\', {\n  name: \'API renamed\',\n})',
    }],
  }

  it('shows the code on the - side and the value from Checkly on the + side, with the legend once', () => {
    expect(uncoloured(formatWriteBackPreview({ writeBack, project, cwd, accountName: 'Acme' }))).toBe([
      'Pull preview · Website ← account Acme',
      '',
      '1 property in 1 file to update',
      '  - in your code   replaced or removed by this pull',
      '  + in Checkly     written to your code by this pull',
      '',
      '~ ApiCheck api  src/api.check.ts',
      '    new ApiCheck(\'api\', {',
      '  -   name: \'API\',',
      '  +   name: \'API renamed\',',
      '    })',
      // Not done yet, so the note is in the present tense.
      '  ~ name: replaces a local edit',
      '',
    ].join('\n'))
  })

  it('says a local edit was replaced once the code is updated', () => {
    expect(uncoloured(formatWriteBackUpdated({ writeBack, project, cwd }))).toContain('  ~ name: replaced a local edit')
  })
})

describe('writeBackChangeLines and writeBackSkipLines', () => {
  it('keeps the code after a line comment readable on one line', () => {
    const writeBack: WriteBackPlan = {
      ...empty,
      applied: [{
        file: path.join('src', 'api.check.ts'), type: 'check', logicalId: 'api', property: 'alertChannels',
        previous: '[\n  email, // the team\'s inbox\n]',
        rendered: '[\n  email, // the team\'s inbox\n  AlertChannel.fromId(5), // Email to a@example.com */x\n  \'https://x\',\n]',
        replacesLocalEdit: false,
      }],
    }
    expect(writeBackChangeLines({ writeBack, project })).toEqual([
      'Update ApiCheck api alertChannels in src/api.check.ts: [ email, /* the team\'s inbox */ ] → '
      + '[ email, /* the team\'s inbox */ AlertChannel.fromId(5), /* Email to a@example.com * /x */ \'https://x\', ]',
    ])
  })

  it('names each property with its old and new source, and each refusal with its reason', () => {
    const writeBack: WriteBackPlan = {
      ...empty,
      applied: [
        { file: path.join('src', 'api.check.ts'), type: 'check', logicalId: 'api', property: 'name', previous: '\'API\'', rendered: '\'API v2\'', replacesLocalEdit: false },
        { file: path.join('src', 'api.check.ts'), type: 'check', logicalId: 'api', property: 'tags', rendered: '[\n  \'a\',\n]', replacesLocalEdit: true },
        {
          file: path.join('src', 'api.check.ts'), type: 'check', logicalId: 'api', property: 'alertChannels',
          previous: '[email]', rendered: '[]', replacesLocalEdit: false, note: 'email was switched off in Checkly',
        },
      ],
      skipped: [
        { type: 'check-group', logicalId: 'grp', property: '/runParallel', reason: 'not a property this tool can update' },
        { type: 'dashboard', logicalId: 'gone', reason: 'not found in the project' },
      ],
    }
    expect(writeBackChangeLines({ writeBack, project })).toEqual([
      'Update ApiCheck api name in src/api.check.ts: \'API\' → \'API v2\'',
      'Update ApiCheck api tags in src/api.check.ts: not set → [ \'a\', ] (replaces a local edit)',
      'Update ApiCheck api alertChannels in src/api.check.ts: [email] → [] (email was switched off in Checkly)',
    ])
    expect(writeBackSkipLines({ writeBack, project })).toEqual([
      'Not updated CheckGroupV2 grp runParallel: not a property this tool can update',
      'Not updated Dashboard gone: not found in the project',
    ])
  })
})
