import path from 'node:path'

import { v4 as uuidv4 } from 'uuid'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'

import { FixtureSandbox } from '../../testing/fixture-sandbox.js'
import { ParseProjectOutput } from '../../commands/debug/parse-project.js'

async function parseProject (fixt: FixtureSandbox, ...args: string[]): Promise<ParseProjectOutput> {
  const result = await fixt.run('pnpm', [
    'checkly',
    'debug',
    'parse-project',
    ...args,
  ])

  if (result.exitCode !== 0) {
    // eslint-disable-next-line no-console
    console.error('stderr', result.stderr)
    // eslint-disable-next-line no-console
    console.error('stdout', result.stdout)
  }

  expect(result.exitCode).toBe(0)

  const output: ParseProjectOutput = JSON.parse(result.stdout)

  return output
}

const DEFAULT_FIXT_TIMEOUT = 180_000

describe('parseProject()', () => {
  describe('simple-project', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'project-parser-fixtures', 'simple-project'),
      })
    }, DEFAULT_FIXT_TIMEOUT)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('should parse a simple project', async () => {
      const output = await parseProject(fixt)

      expect(output).toEqual(expect.objectContaining({
        diagnostics: expect.objectContaining({
          fatal: false,
        }),
        payload: expect.objectContaining({
          project: expect.objectContaining({
            logicalId: 'project-id',
            name: 'project name',
            repoUrl: 'https://github.com/checkly/checkly-cli',
          }),
          resources: expect.arrayContaining([
            expect.objectContaining({
              type: 'check',
              logicalId: 'browser-check-1',
            }),
            expect.objectContaining({
              type: 'check',
              logicalId: 'browser-check-2',
            }),
            expect.objectContaining({
              type: 'check',
              logicalId: 'api-check-1',
            }),
          ]),
        }),
      }))
      expect(output.payload.resources).toHaveLength(3)
    })
  })

  describe('simple-project-with-pl', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'project-parser-fixtures', 'simple-project-with-pl'),
      })
    }, DEFAULT_FIXT_TIMEOUT)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('should parse a simple project with private-locations', async () => {
      const privateLocationId = uuidv4()

      const output = await parseProject(
        fixt,
        '--inject-private-location',
        `${privateLocationId}:my-external-private-location`,
      )

      expect(output).toEqual(expect.objectContaining({
        diagnostics: expect.objectContaining({
          fatal: false,
        }),
        payload: expect.objectContaining({
          project: expect.objectContaining({
            logicalId: 'project-id',
            name: 'project name',
            repoUrl: 'https://github.com/checkly/checkly-cli',
          }),
          resources: expect.arrayContaining([
            expect.objectContaining({
              type: 'check-group',
              logicalId: 'group-1',
            }),
            expect.objectContaining({
              type: 'check',
              logicalId: 'browser-check-1',
            }),
            expect.objectContaining({
              type: 'private-location',
              logicalId: 'private-location-1',
              member: true,
            }),
            expect.objectContaining({
              type: 'private-location',
              logicalId: `private-location-${privateLocationId}`,
              member: false,
            }),
            expect.objectContaining({
              type: 'private-location-check-assignment',
              logicalId: 'private-location-check-assignment#browser-check-1#private-location-1',
            }),
            expect.objectContaining({
              type: 'private-location-check-assignment',
              logicalId: `private-location-check-assignment#browser-check-1#private-location-${privateLocationId}`,
            }),
            expect.objectContaining({
              type: 'private-location-group-assignment',
              logicalId: 'private-location-group-assignment#group-1#private-location-1',
            }),
            expect.objectContaining({
              type: 'private-location-group-assignment',
              logicalId: `private-location-group-assignment#group-1#private-location-${privateLocationId}`,
            }),
          ]),
        }),
      }))
      expect(output.payload.resources).toHaveLength(8)
    })
  })

  // A deploy leaves test-only checks out, and Checkly refuses one with an
  // assignment that refers to a check it does not contain.
  describe('test-only-private-location-project', () => {
    const externalId = '6a1fbd84-7d43-4c0e-9d1e-0b6f6c0b2a11'
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'project-parser-fixtures', 'test-only-private-location-project'),
      })
    }, DEFAULT_FIXT_TIMEOUT)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('does not assign private locations to a test-only check', async () => {
      const output = await parseProject(
        fixt,
        '--inject-private-location',
        `${externalId}:external-location`,
        '--inject-private-location',
        '0d9b7c1e-3f52-4a86-b1c4-5e8a2f7d6c90:test-only-location',
      )

      expect(output.diagnostics.fatal).toBe(false)
      const logicalIds = (type: string) => output.payload!.resources
        .filter(resource => resource.type === type)
        .map(({ logicalId }) => logicalId)
        .sort()
      expect(logicalIds('check')).toEqual(['deployed-check'])
      // The location only the test-only check uses is not referred to either.
      expect(logicalIds('private-location')).toEqual([
        'own-location',
        `private-location-${externalId}`,
      ])
      expect(logicalIds('private-location-check-assignment')).toEqual([
        'private-location-check-assignment#deployed-check#own-location',
        `private-location-check-assignment#deployed-check#private-location-${externalId}`,
      ])
    })
  })

  // Generated code refers to a private location outside the project by its
  // slug name, while an import plan pre-creates the assignments that a
  // `PrivateLocation.fromId()` reference makes. The two must agree, or the
  // first deploy after an import would duplicate the assignments.
  describe('external-private-location-project', () => {
    const externalId = '6a1fbd84-7d43-4c0e-9d1e-0b6f6c0b2a11'
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'project-parser-fixtures', 'external-private-location-project'),
      })
    }, DEFAULT_FIXT_TIMEOUT)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('assigns a location referred to by slug name as one referred to by ID', async () => {
      const output = await parseProject(
        fixt,
        '--inject-private-location',
        `${externalId}:external-location`,
      )

      expect(output.diagnostics.fatal).toBe(false)
      const assignments = output.payload.resources
        .filter(({ type }) => type.startsWith('private-location'))
        .map(({ type, logicalId }) => ({ type, logicalId }))
        .sort((a, b) => a.logicalId.localeCompare(b.logicalId))
      expect(assignments).toEqual([
        { type: 'private-location', logicalId: `private-location-${externalId}` },
        {
          type: 'private-location-check-assignment',
          logicalId: `private-location-check-assignment#from-id-check#private-location-${externalId}`,
        },
        {
          type: 'private-location-check-assignment',
          logicalId: `private-location-check-assignment#slug-check#private-location-${externalId}`,
        },
        {
          type: 'private-location-group-assignment',
          logicalId: `private-location-group-assignment#slug-group#private-location-${externalId}`,
        },
      ])
    })
  })

  describe('typescript-project', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'project-parser-fixtures', 'typescript-project'),
      })
    }, DEFAULT_FIXT_TIMEOUT)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('should parse a project with TypeScript check files', async () => {
      const output = await parseProject(
        fixt,
        '--inject-private-location',
        '70c4ded4-2229-45a7-acf4-6b1eb56a86df:my-external-private-location',
      )

      expect(output).toEqual(expect.objectContaining({
        diagnostics: expect.objectContaining({
          fatal: false,
        }),
        payload: expect.objectContaining({
          project: expect.objectContaining({
            logicalId: 'ts-project-id',
            name: 'ts project',
            repoUrl: 'https://github.com/checkly/checkly-cli',
          }),
          resources: expect.arrayContaining([
            expect.objectContaining({
              type: 'check',
              logicalId: 'ts-check',
            }),
          ]),
        }),
      }))
      expect(output.payload.resources).toHaveLength(1)
    })
  })

  describe('multiple-glob-patterns-project', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'project-parser-fixtures', 'multiple-glob-patterns-project'),
      })
    }, DEFAULT_FIXT_TIMEOUT)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('should parse a project with multiple glob patterns and deduplicate overlapping patterns', async () => {
      const output = await parseProject(fixt)

      expect(output).toEqual(expect.objectContaining({
        diagnostics: expect.objectContaining({
          fatal: false,
        }),
        payload: expect.objectContaining({
          project: expect.objectContaining({
            logicalId: 'glob-project-id',
            name: 'glob project',
            repoUrl: 'https://github.com/checkly/checkly-cli',
          }),
          resources: expect.arrayContaining([
            expect.objectContaining({
              type: 'check',
              logicalId: 'nested',
            }),
            expect.objectContaining({
              type: 'check',
              logicalId: 'check1',
            }),
            expect.objectContaining({
              type: 'check',
              logicalId: 'check2',
            }),
            expect.objectContaining({
              type: 'check',
              logicalId: '__checks1__/__nested-checks__/nested.spec.js',
            }),
            expect.objectContaining({
              type: 'check',
              logicalId: '__checks1__/check1.spec.js',
            }),
            expect.objectContaining({
              type: 'check',
              logicalId: '__checks2__/check2.spec.js',
            }),
          ]),
        }),
      }))
      expect(output.payload.resources).toHaveLength(6)
    })
  })

  describe('empty-script-project', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'project-parser-fixtures', 'empty-script-project'),
      })
    }, DEFAULT_FIXT_TIMEOUT)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('should report error diagnostics for empty browser-check script on validation', async () => {
      const output = await parseProject(fixt)

      expect(output).toEqual(expect.objectContaining({
        diagnostics: expect.objectContaining({
          fatal: true,
          observations: expect.arrayContaining([
            expect.objectContaining({
              message: expect.stringContaining(' must not be empty.'),
            }),
          ]),
        }),
      }))
    })
  })

  describe('empty-env-project', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'project-parser-fixtures', 'empty-env-project'),
      })
    }, DEFAULT_FIXT_TIMEOUT)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('should report error diagnostics for empty environment variable on validate', async () => {
      const output = await parseProject(fixt)

      expect(output).toEqual(expect.objectContaining({
        diagnostics: expect.objectContaining({
          fatal: true,
          observations: expect.arrayContaining([
            expect.objectContaining({
              message: expect.stringContaining('Reason: Value must not be empty.'),
            }),
          ]),
        }),
      }))
    })
  })

  describe('missing-secret-project', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'project-parser-fixtures', 'missing-secret-project'),
      })
    }, DEFAULT_FIXT_TIMEOUT)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('should report an alert channel secret that is not set', async () => {
      const output = await parseProject(fixt)

      expect(output).toEqual(expect.objectContaining({
        diagnostics: expect.objectContaining({
          fatal: true,
          observations: expect.arrayContaining([
            expect.objectContaining({
              message: expect.stringContaining('The value of "secret" is not set.'),
            }),
            // From the alert channel in checkly.config.js.
            expect.objectContaining({
              message: expect.stringContaining('The value of "apiKey" is not set.'),
            }),
          ]),
        }),
      }))
    })

    // pw-test never sends alert channels. The check must be off before
    // checkly.config.js constructs its alert channel.
    it('should not report alert channel secrets when emulating pw-test', async () => {
      const output = await parseProject(fixt, '--emulate-pw-test')

      expect(output.diagnostics.observations).not.toContainEqual(expect.objectContaining({
        message: expect.stringContaining('The value of'),
      }))
    })
  })

  describe('multistep-browser-glob-patterns', () => {
    let fixt: FixtureSandbox

    beforeAll(async () => {
      fixt = await FixtureSandbox.create({
        source: path.join(__dirname, 'project-parser-fixtures', 'multistep-browser-glob-patterns'),
      })
    }, DEFAULT_FIXT_TIMEOUT)

    afterAll(async () => {
      await fixt?.destroy()
    })

    it('should parse a project with multistep & browser glob patterns', async () => {
      const output = await parseProject(fixt)

      expect(output).toEqual(expect.objectContaining({
        diagnostics: expect.objectContaining({
          fatal: false,
        }),
        payload: expect.objectContaining({
          project: expect.objectContaining({
            logicalId: 'glob-project-id',
            name: 'glob project',
            repoUrl: 'https://github.com/checkly/checkly-cli',
          }),
          resources: expect.arrayContaining([
            expect.objectContaining({
              type: 'check',
              logicalId: '__checks__/browser/check2.spec.js',
            }),
            expect.objectContaining({
              type: 'check',
              logicalId: '__checks__/multistep/check1.spec.js',
            }),
          ]),
        }),
      }))
      expect(output.payload.resources).toHaveLength(2)
    })

    it('should apply the defaults of the section of each check type, and the shared ones otherwise', async () => {
      const output = await parseProject(fixt)

      expect(output.payload.resources).toEqual(expect.arrayContaining([
        expect.objectContaining({
          logicalId: '__checks__/browser/check2.spec.js',
          payload: expect.objectContaining({ frequency: 30, tags: ['browser'], locations: ['eu-central-1'] }),
        }),
        expect.objectContaining({
          logicalId: '__checks__/multistep/check1.spec.js',
          payload: expect.objectContaining({ frequency: 60, tags: ['multistep'], locations: ['eu-central-1'] }),
        }),
      ]))
    })
  })
})
