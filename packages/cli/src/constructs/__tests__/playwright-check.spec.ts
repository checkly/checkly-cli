import path from 'node:path'

import { describe, it, expect, beforeAll, afterAll } from 'vitest'

import { FixtureSandbox } from '../../testing/fixture-sandbox.js'
import {
  DEFAULT_TEST_TIMEOUT,
  listTarFiles,
  parseProject,
  readTarEntryContent,
} from './playwright-check-helpers.js'

describe('PlaywrightCheck', () => {
  it('should synthesize group', async () => {
    const fixt = await FixtureSandbox.create({
      template: 'playwright',
      source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-group-mapping'),
    })

    try {
      const output = await parseProject(fixt)

      expect(output).toEqual(expect.objectContaining({
        diagnostics: expect.objectContaining({
          fatal: false,
        }),
        payload: expect.objectContaining({
          resources: expect.arrayContaining([
            expect.objectContaining({
              logicalId: 'group',
              type: 'check-group',
              member: true,
            }),
            expect.objectContaining({
              logicalId: 'check',
              type: 'check',
              member: true,
              payload: expect.objectContaining({
                groupId: {
                  ref: 'group',
                },
              }),
            }),
            // An ungrouped check must send null so deploy removes it from any
            // group it belonged to before.
            expect.objectContaining({
              logicalId: 'ungrouped-check',
              type: 'check',
              payload: expect.objectContaining({
                groupId: null,
              }),
            }),
          ]),
        }),
      }))
    } finally {
      await fixt.destroy()
    }
  }, DEFAULT_TEST_TIMEOUT)

  it('should attach playwrightChecks config entries to groups declared in the config', async () => {
    const fixt = await FixtureSandbox.create({
      template: 'playwright',
      source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-group-in-config'),
    })

    try {
      const output = await parseProject(fixt)

      expect(output).toEqual(expect.objectContaining({
        diagnostics: expect.objectContaining({
          fatal: false,
        }),
        payload: expect.objectContaining({
          resources: expect.arrayContaining([
            expect.objectContaining({
              logicalId: 'config-group',
              type: 'check-group',
              member: true,
              payload: expect.objectContaining({
                name: 'Config Group',
              }),
            }),
            expect.objectContaining({
              logicalId: 'check',
              type: 'check',
              member: true,
              payload: expect.objectContaining({
                groupId: {
                  ref: 'config-group',
                },
              }),
            }),
            expect.objectContaining({
              logicalId: 'check-group-123',
              type: 'check-group',
              physicalId: 123,
              member: false,
            }),
            expect.objectContaining({
              logicalId: 'check-existing-group',
              type: 'check',
              member: true,
              payload: expect.objectContaining({
                groupId: {
                  ref: 'check-group-123',
                },
              }),
            }),
          ]),
        }),
      }))
    } finally {
      await fixt.destroy()
    }
  }, DEFAULT_TEST_TIMEOUT)

  describe('validation', () => {
    it('should error if a playwrightChecks config entry sets groupName', async () => {
      const fixt = await FixtureSandbox.create({
        template: 'playwright',
        source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-groupName-removed'),
      })

      try {
        const output = await parseProject(fixt)

        expect(output).toEqual(expect.objectContaining({
          diagnostics: expect.objectContaining({
            fatal: true,
            observations: expect.arrayContaining([
              expect.objectContaining({
                message: expect.stringContaining('Property "groupName" has been removed.'),
              }),
            ]),
          }),
        }))
      } finally {
        await fixt.destroy()
      }
    }, DEFAULT_TEST_TIMEOUT)

    it('should error if retryStrategy is set', async () => {
      const fixt = await FixtureSandbox.create({
        template: 'playwright',
        source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-retryStrategy-not-allowed'),
      })

      try {
        const output = await parseProject(fixt)

        expect(output).toEqual(expect.objectContaining({
          diagnostics: expect.objectContaining({
            fatal: true,
            benign: false,
            observations: expect.arrayContaining([
              expect.objectContaining({
                message: expect.stringContaining('Property "retryStrategy" is not supported.'),
              }),
            ]),
          }),
        }))
      } finally {
        await fixt.destroy()
      }
    }, DEFAULT_TEST_TIMEOUT)

    it('should error if doubleCheck is set', async () => {
      const fixt = await FixtureSandbox.create({
        template: 'playwright',
        source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-doubleCheck-not-allowed'),
      })

      try {
        const output = await parseProject(fixt)

        expect(output).toEqual(expect.objectContaining({
          diagnostics: expect.objectContaining({
            fatal: true,
            benign: false,
            observations: expect.arrayContaining([
              expect.objectContaining({
                message: expect.stringContaining('Property "doubleCheck" is not supported.'),
              }),
            ]),
          }),
        }))
      } finally {
        await fixt.destroy()
      }
    }, DEFAULT_TEST_TIMEOUT)

    describe('test-global-files-bundling-with-projects', () => {
      let fixt: FixtureSandbox
      beforeAll(async () => {
        fixt = await FixtureSandbox.create({
          template: 'playwright',
          source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-global-files-bundling-with-projects'),
        })
      }, DEFAULT_TEST_TIMEOUT)

      afterAll(async () => {
        await fixt?.destroy()
      })

      it('should include global files', async () => {
        const output = await parseProject(fixt)

        expect(output).toEqual(expect.objectContaining({
          diagnostics: expect.objectContaining({
            fatal: false,
          }),
          payload: expect.objectContaining({
            resources: expect.arrayContaining([
              expect.objectContaining({
                logicalId: 'my-check',
                type: 'check',
                member: true,
                payload: expect.objectContaining({
                  codeBundlePath: expect.stringMatching(/.tar.gz$/),
                }),
              }),
            ]),
          }),
        }))

        const {
          codeBundlePath,
        } = output.payload.resources[0].payload as any

        const files = await listTarFiles(codeBundlePath)

        expect(files.sort()).toEqual([
          'lib/setup-util.ts',
          'lib/teardown-util.ts',
          'package.json',
          'playwright.config.ts',
          'pnpm-lock.yaml',
          'setup.ts',
          'teardown.ts',
          'tsconfig.playwright.json',
        ])
      }, DEFAULT_TEST_TIMEOUT)
    })

    describe('test-global-files-bundling-without-projects', () => {
      let fixt: FixtureSandbox
      beforeAll(async () => {
        fixt = await FixtureSandbox.create({
          template: 'playwright',
          source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-global-files-bundling-without-projects'),
        })
      }, DEFAULT_TEST_TIMEOUT)

      afterAll(async () => {
        await fixt?.destroy()
      })

      it('should include global files', async () => {
        const output = await parseProject(fixt)

        expect(output).toEqual(expect.objectContaining({
          diagnostics: expect.objectContaining({
            fatal: false,
          }),
          payload: expect.objectContaining({
            resources: expect.arrayContaining([
              expect.objectContaining({
                logicalId: 'my-check',
                type: 'check',
                member: true,
                payload: expect.objectContaining({
                  codeBundlePath: expect.stringMatching(/.tar.gz$/),
                }),
              }),
            ]),
          }),
        }))

        const {
          codeBundlePath,
        } = output.payload.resources[0].payload as any

        const files = await listTarFiles(codeBundlePath)

        expect(files.sort()).toEqual([
          'lib/setup-util.ts',
          'lib/teardown-util.ts',
          'package.json',
          'playwright.config.ts',
          'pnpm-lock.yaml',
          'setup.ts',
          'teardown.ts',
          'tsconfig.playwright.json',
        ])
      }, DEFAULT_TEST_TIMEOUT)
    })

    describe('headless', () => {
      it('should error if headless: false is set globally', async () => {
        const fixt = await FixtureSandbox.create({
          template: 'playwright',
          source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-headless-false-not-allowed'),
        })

        try {
          const output = await parseProject(fixt)

          expect(output).toEqual(expect.objectContaining({
            diagnostics: expect.objectContaining({
              fatal: true,
              benign: false,
              observations: expect.arrayContaining([
                expect.objectContaining({
                  message: expect.stringContaining('The value provided for property "headless" is not valid.'),
                }),
              ]),
            }),
          }))
        } finally {
          await fixt.destroy()
        }
      }, DEFAULT_TEST_TIMEOUT)

      it('should error if headless: false is set in a project', async () => {
        const fixt = await FixtureSandbox.create({
          template: 'playwright',
          source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-headless-false-in-project-not-allowed'),
        })

        try {
          const output = await parseProject(fixt)

          expect(output).toEqual(expect.objectContaining({
            diagnostics: expect.objectContaining({
              fatal: true,
              benign: false,
              observations: expect.arrayContaining([
                expect.objectContaining({
                  message: expect.stringContaining('The value provided for property "headless" is not valid.'),
                }),
                expect.objectContaining({
                  message: expect.stringContaining('in project "chromium"'),
                }),
              ]),
            }),
          }))
        } finally {
          await fixt.destroy()
        }
      }, DEFAULT_TEST_TIMEOUT)

      it('should not error if headless: true is set', async () => {
        const fixt = await FixtureSandbox.create({
          template: 'playwright',
          source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-headless-true-allowed'),
        })

        try {
          const output = await parseProject(fixt)

          expect(output).toEqual(expect.objectContaining({
            diagnostics: expect.objectContaining({
              fatal: false,
              benign: true,
              observations: expect.not.arrayContaining([
                expect.objectContaining({
                  message: expect.stringContaining('The value provided for property "headless" is not valid.'),
                }),
              ]),
            }),
          }))
        } finally {
          await fixt.destroy()
        }
      }, DEFAULT_TEST_TIMEOUT)

      it('should not error if headless is not set', async () => {
        const fixt = await FixtureSandbox.create({
          template: 'playwright',
          source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-headless-unset-allowed'),
        })

        try {
          const output = await parseProject(fixt)

          expect(output).toEqual(expect.objectContaining({
            diagnostics: expect.objectContaining({
              fatal: false,
              benign: true,
              observations: expect.not.arrayContaining([
                expect.objectContaining({
                  message: expect.stringContaining('The value provided for property "headless" is not valid.'),
                }),
              ]),
            }),
          }))
        } finally {
          await fixt.destroy()
        }
      }, DEFAULT_TEST_TIMEOUT)
    })

    describe('webServer', () => {
      it('should warn if webServer is configured in playwright config when running pw-test', async () => {
        const fixt = await FixtureSandbox.create({
          template: 'playwright',
          source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-webServer'),
        })

        try {
          const output = await parseProject(
            fixt,
            '--emulate-pw-test',
          )

          expect(output).toEqual(expect.objectContaining({
            diagnostics: expect.objectContaining({
              fatal: false,
              benign: false,
              observations: expect.arrayContaining([
                expect.objectContaining({
                  title: expect.stringContaining('webServer configuration detected'),
                  message: expect.stringContaining('webServer configuration requires additional files'),
                }),
              ]),
            }),
          }))
        } finally {
          await fixt.destroy()
        }
      }, DEFAULT_TEST_TIMEOUT)

      it('should not warn about webServer when not running pw-test command', async () => {
        const fixt = await FixtureSandbox.create({
          template: 'playwright',
          source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-webServer'),
        })

        try {
          const output = await parseProject(
            fixt,
          )

          expect(output).toEqual(expect.objectContaining({
            diagnostics: expect.objectContaining({
              fatal: false,
              benign: true,
              observations: expect.not.arrayContaining([
                expect.objectContaining({
                  title: expect.stringContaining('webServer configuration detected'),
                }),
              ]),
            }),
          }))
        } finally {
          await fixt.destroy()
        }
      }, DEFAULT_TEST_TIMEOUT)

      it('should not warn about webServer when --include flag is provided', async () => {
        const fixt = await FixtureSandbox.create({
          template: 'playwright',
          source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-webServer'),
        })

        try {
          const output = await parseProject(
            fixt,
            '--emulate-pw-test',
            '--include', 'foobar',
          )

          expect(output).toEqual(expect.objectContaining({
            diagnostics: expect.objectContaining({
              fatal: false,
              benign: true,
              observations: expect.not.arrayContaining([
                expect.objectContaining({
                  title: expect.stringContaining('webServer configuration detected'),
                }),
              ]),
            }),
          }))
        } finally {
          await fixt.destroy()
        }
      }, DEFAULT_TEST_TIMEOUT)
    })

    describe('installCommand', () => {
      it('should warn when installCommand contains playwright install', async () => {
        const fixt = await FixtureSandbox.create({
          template: 'playwright',
          source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-installCommand-unnecessary-playwright-install-warn'),
        })

        try {
          const output = await parseProject(fixt)

          expect(output).toEqual(expect.objectContaining({
            diagnostics: expect.objectContaining({
              fatal: false,
              benign: false,
              observations: expect.arrayContaining([
                expect.objectContaining({
                  title: expect.stringContaining('Unnecessary browser installation detected'),
                  message: expect.stringContaining('installCommand contains "playwright install"'),
                }),
              ]),
            }),
          }))
        } finally {
          await fixt.destroy()
        }
      }, DEFAULT_TEST_TIMEOUT)

      it('should not warn when installCommand does not contain playwright install', async () => {
        const fixt = await FixtureSandbox.create({
          template: 'playwright',
          source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-installCommand-allowed'),
        })

        try {
          const output = await parseProject(fixt)

          expect(output).toEqual(expect.objectContaining({
            diagnostics: expect.objectContaining({
              fatal: false,
              benign: true,
              observations: expect.not.arrayContaining([
                expect.objectContaining({
                  title: expect.stringContaining('Unnecessary browser installation detected'),
                  message: expect.stringContaining('installCommand contains "playwright install"'),
                }),
              ]),
            }),
          }))
        } finally {
          await fixt.destroy()
        }
      }, DEFAULT_TEST_TIMEOUT)
    })

    describe('dependencyCacheVersion', () => {
      it('should change the cacheHash when the dependency cache version is set', async () => {
        const fixt = await FixtureSandbox.create({
          template: 'playwright',
          source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-dependency-cache-version'),
        })

        const cacheHashFor = async (...args: string[]): Promise<string> => {
          const output = await parseProject(fixt, ...args)
          expect(output.diagnostics).toEqual(expect.objectContaining({
            fatal: false,
          }))
          const check = output.payload.resources.find(resource => resource.type === 'check')!
          const cacheHash = (check.payload as any).cacheHash
          expect(cacheHash).toMatch(/^[0-9a-f]{64}$/)
          return cacheHash
        }

        try {
          const withoutVersion = await cacheHashFor()
          const withVersion = await cacheHashFor('--config', 'checkly.with-version.config.ts')

          expect(withVersion).not.toBe(withoutVersion)
        } finally {
          await fixt.destroy()
        }
      }, DEFAULT_TEST_TIMEOUT)
    })

    describe('runner registries', () => {
      it('ships .checkly/config/registries.json and changes the cacheHash when runner.registries is set', async () => {
        const fixt = await FixtureSandbox.create({
          template: 'playwright',
          source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-runner-registries'),
        })

        const bundleFor = async (...args: string[]): Promise<{ codeBundlePath: string, cacheHash: string }> => {
          const output = await parseProject(fixt, ...args)
          expect(output.diagnostics).toEqual(expect.objectContaining({
            fatal: false,
          }))
          const check = output.payload.resources.find(resource => resource.type === 'check')!
          const { codeBundlePath, cacheHash } = check.payload as any
          expect(cacheHash).toMatch(/^[0-9a-f]{64}$/)
          return { codeBundlePath, cacheHash }
        }

        try {
          const without = await bundleFor()
          expect(await listTarFiles(without.codeBundlePath)).not.toContain('.checkly/config/registries.json')

          const withRegistries = await bundleFor('--config', 'checkly.with-registries.config.ts')
          expect(await listTarFiles(withRegistries.codeBundlePath)).toContain('.checkly/config/registries.json')

          const content = await readTarEntryContent(withRegistries.codeBundlePath, '.checkly/config/registries.json')
          expect(JSON.parse(content)).toEqual({
            version: 1,
            upstreams: {
              internal: {
                // Normalized with the trailing slash the config omits; the
                // token ships unexpanded.
                url: 'https://npm.example.com/npm-group/',
                auth: { type: 'bearer', token: '${INTERNAL_NPM_TOKEN}' },
              },
              npmjs: { url: 'https://registry.npmjs.org/' },
            },
            packages: [
              { pattern: '@acme/**', upstreams: ['internal'] },
              { pattern: '**', upstreams: ['npmjs', 'internal'] },
            ],
          })

          expect(withRegistries.cacheHash).not.toBe(without.cacheHash)
        } finally {
          await fixt.destroy()
        }
      }, DEFAULT_TEST_TIMEOUT)
    })

    describe('testCommand', () => {
      it('should warn when testCommand contains playwright install', async () => {
        const fixt = await FixtureSandbox.create({
          template: 'playwright',
          source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-testCommand-unnecessary-playwright-install-warn'),
        })

        try {
          const output = await parseProject(fixt)

          expect(output).toEqual(expect.objectContaining({
            diagnostics: expect.objectContaining({
              fatal: false,
              benign: false,
              observations: expect.arrayContaining([
                expect.objectContaining({
                  title: expect.stringContaining('Unnecessary browser installation detected'),
                  message: expect.stringContaining('testCommand contains "playwright install"'),
                }),
              ]),
            }),
          }))
        } finally {
          await fixt.destroy()
        }
      }, DEFAULT_TEST_TIMEOUT)

      it('should not warn when testCommand does not playwright install', async () => {
        const fixt = await FixtureSandbox.create({
          template: 'playwright',
          source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-testCommand-allowed'),
        })

        try {
          const output = await parseProject(fixt)

          expect(output).toEqual(expect.objectContaining({
            diagnostics: expect.objectContaining({
              fatal: false,
              benign: true,
              observations: expect.not.arrayContaining([
                expect.objectContaining({
                  title: expect.stringContaining('Unnecessary browser installation detected'),
                  message: expect.stringContaining('testCommand contains "playwright install"'),
                }),
              ]),
            }),
          }))
        } finally {
          await fixt.destroy()
        }
      }, DEFAULT_TEST_TIMEOUT)
    })
  })

  describe('engine version resolution', () => {
    it('should send a devEngines.runtime range as written, ahead of .node-version and without a notice', async () => {
      const fixt = await FixtureSandbox.create({
        template: 'playwright',
        source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-engine-node-dev-engines-range'),
      })

      try {
        const output = await parseProject(fixt)

        // devEngines.runtime wins over .node-version, and its bun entry is
        // not a Node.js version. Checkly resolves or refuses the range.
        expect(output.diagnostics.observations).toEqual([])
        expect(output.payload.resources).toEqual(expect.arrayContaining([
          expect.objectContaining({
            logicalId: 'sample-1',
            payload: expect.objectContaining({ engine: 'node', engineVersion: '^18.20.0' }),
          }),
        ]))
      } finally {
        await fixt.destroy()
      }
    }, DEFAULT_TEST_TIMEOUT)

    it('should error when auto-detected Bun version is denied', async () => {
      const fixt = await FixtureSandbox.create({
        template: 'playwright',
        source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-engine-bun-denied'),
      })

      try {
        const output = await parseProject(fixt)

        expect(output.diagnostics.fatal).toBe(true)
        expect(output.diagnostics.observations).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              message: expect.stringContaining('Bun 2.0'),
            }),
          ]),
        )
      } finally {
        await fixt.destroy()
      }
    }, DEFAULT_TEST_TIMEOUT)

    it('should not produce diagnostics when auto-detected Node version is valid', async () => {
      const fixt = await FixtureSandbox.create({
        template: 'playwright',
        source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-engine-node-valid'),
      })

      try {
        const output = await parseProject(fixt)

        expect(output.diagnostics.observations).toEqual([])
      } finally {
        await fixt.destroy()
      }
    }, DEFAULT_TEST_TIMEOUT)
  })

  describe('defaults', () => {
    it('should ignore retryStrategy from session check defaults', async () => {
      const fixt = await FixtureSandbox.create({
        template: 'playwright',
        source: path.join(__dirname, 'fixtures', 'playwright-check', 'test-cases', 'test-retryStrategy-default-ignored'),
      })

      try {
        const output = await parseProject(fixt)

        expect(output).toEqual(expect.objectContaining({
          diagnostics: expect.objectContaining({
            fatal: false,
          }),
          payload: expect.objectContaining({
            resources: expect.arrayContaining([
              expect.objectContaining({
                logicalId: 'check',
                type: 'check',
                member: true,
                payload: expect.not.objectContaining({
                  retryStrategy: expect.anything(),
                }),
              }),
            ]),
          }),
        }))
      } finally {
        await fixt.destroy()
      }
    }, DEFAULT_TEST_TIMEOUT)
  })
})
