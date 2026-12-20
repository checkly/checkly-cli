import fs from 'node:fs/promises'

import { shellQuote } from '../services/shell.js'
import { RuntimeCheck, RuntimeCheckProps } from './check.js'
import {
  InvalidPropertyValueDiagnostic,
  RemovedPropertyDiagnostic,
  SubstitutedPropertyValueDiagnostic,
  UnsatisfiedLocalPrerequisitesDiagnostic,
  UnsupportedPropertyDiagnostic,
} from './construct-diagnostics.js'
import { Diagnostics, WarningDiagnostic } from './diagnostics.js'
import { PlaywrightCheckBundle } from './playwright-check-bundle.js'
import { Session } from './session.js'
import { ConfigDefaultsGetter, makeConfigDefaultsGetter } from './check-config.js'
import { CheckConfigDefaults } from '../services/checkly-config-loader.js'
import { Bundler } from '../services/check-parser/bundler.js'
import { detectEngine, normalizeNodeVersion } from '../services/engine-detector.js'
import { resolveEngineVersion } from '../services/engine-resolver.js'
import { Engine, EngineConfig } from './engine.js'
import { engineDeclaringFile } from './internal/engine-declaring-file.js'
import { recordRequestedNodeVersion, requestedNodeVersion } from './internal/node-version-request.js'

/**
 * The Node.js version to send for an explicit engine: a string trimmed and
 * without a leading `v`, and a finite number in its string form, which a plain
 * object in a JavaScript config can hold. Anything else is sent as it is.
 */
function explicitNodeVersion (raw: unknown): string | undefined {
  if (typeof raw === 'string') return normalizeNodeVersion(raw)
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw)
  return undefined
}

/** The check props a Playwright check does not take. */
export type PlaywrightCheckOmittedProp = 'retryStrategy'

export interface PlaywrightCheckProps extends Omit<RuntimeCheckProps, PlaywrightCheckOmittedProp> {
  /**
   * The JavaScript engine used to run the Playwright tests.
   * Use {@link Engine.node} or {@link Engine.bun} to create an engine instance.
   * When omitted, the CLI auto-detects from the project's package.json
   * (devEngines.runtime, engines.runtime), version files (.node-version,
   * .nvmrc, .tool-versions, .bun-version), or package.json volta/engines.
   *
   * @example Engine.node('24')
   * @example Engine.node('^24.11.0')
   * @example Engine.bun('1.4')
   */
  engine?: Engine
  /**
   * Path to the Playwright configuration file (playwright.config.js/ts).
   * This file defines test settings, browser configurations, and project structure.
   *
   * @example "playwright.config.ts"
   */
  playwrightConfigPath: string

  /**
   * Command to install dependencies before running tests.
   * Useful for ensuring test dependencies are available in the runtime environment.
   *
   * @example "npm ci"
   * @example "yarn install --frozen-lockfile"
   */
  installCommand?: string

  /**
   * Command to execute Playwright tests.
   * The check will automatically append configuration, project, and tag arguments.
   *
   * @defaultValue "npx playwright test"
   * @example "npx playwright test --grep@checkly --config=playwright.foo.config.ts"
   * @example "yarn playwright test"
   */
  testCommand?: string

  /**
   * Specific Playwright projects to run from your configuration.
   * Projects let you run tests in different browsers or with different settings.
   *
   * @example "chromium"
   * @example ["chromium", "firefox"]
   * @see {@link https://playwright.dev/docs/test-projects | Playwright Projects}
   */
  pwProjects?: string | string[]

  /**
   * Tags to filter which tests to run using Playwright's grep functionality.
   * Tests matching any of these tags will be executed.
   *
   * @example "@smoke"
   * @example ["@smoke", "@critical"]
   * @see {@link https://playwright.dev/docs/test-annotations#tag-tests | Playwright Test Tags}
   */
  pwTags?: string | string[]

  /**
   * Extra file patterns to bundle alongside the Playwright project.
   *
   * Test files and anything reachable through `import` are already bundled
   * via Playwright's project discovery and the import graph. Use `include`
   * only for non-code assets that specs read via `fs` at runtime, such as
   * markdown, JSON fixtures, or snapshots that aren't imported anywhere.
   *
   * Globs resolve relative to the directory of `playwrightConfigPath`.
   *
   * @example "fixtures/**\/*.json"
   * @example ["fixtures/**\/*.json", "docs/**\/*.md"]
   */
  include?: string | string[]
}

/**
 * Creates a Playwright Check to run end-to-end tests using Playwright Test.
 *
 * Playwright check suites allow you to monitor complex user interactions and workflows
 * by running your existing Playwright test suites as monitoring checks. They support
 * multiple browsers, test filtering, and custom test commands.
 *
 * @example
 * ```typescript
 * // Basic Playwright check
 * new PlaywrightCheck('e2e-login', {
 *   name: 'Login Flow E2E Test',
 *   playwrightConfigPath: '../playwright.config.js',
 *   frequency: Frequency.EVERY_10M,
 *   locations: ['us-east-1', 'eu-west-1']
 * })
 *
 * // Advanced check with projects and tags
 * new PlaywrightCheck('critical-flows', {
 *   name: 'Critical User Flows',
 *   playwrightConfigPath: '../playwright.config.js',
 *   installCommand: 'npm ci',
 *   pwProjects: ['chromium', 'firefox'],
 *   pwTags: ['@smoke', '@critical'],
 *   // `include` is for non-code assets read via `fs` at runtime;
 *   // imported files are bundled automatically.
 *   include: ['fixtures/**\/*.json'],
 *   group: e2eGroup,
 *   frequency: Frequency.EVERY_5M
 * })
 * ```
 *
 * @see {@link https://www.checklyhq.com/docs/constructs/playwright-check/ | PlaywrightCheck API Reference}
 * @see {@link https://www.checklyhq.com/docs/detect/synthetic-monitoring/playwright-checks/overview/ | Playwright Checks Documentation}
 * @see {@link https://playwright.dev/ | Playwright Documentation}
 */
export class PlaywrightCheck extends RuntimeCheck {
  installCommand?: string
  testCommand?: string
  playwrightConfigPath: string
  pwProjects: string[]
  pwTags: string[]
  include: string[]
  engine?: Engine
  #removedGroupNameSet: boolean

  constructor (logicalId: string, props: PlaywrightCheckProps) {
    super(logicalId, props)

    const config = this.applyConfigDefaults(props)

    this.engine = config.engine
    this.installCommand = config.installCommand
    this.pwProjects = config.pwProjects
      ? (Array.isArray(config.pwProjects) ? config.pwProjects : [config.pwProjects])
      : []
    this.pwTags = config.pwTags
      ? (Array.isArray(config.pwTags) ? config.pwTags : [config.pwTags])
      : []
    this.include = config.include
      ? (Array.isArray(config.include) ? config.include : [config.include])
      : []
    this.testCommand = config.testCommand
    // The props type no longer has `groupName`, but plain JavaScript, a
    // type assertion or a `playwrightChecks` entry in the Checkly config
    // can still pass it; validate() reports it.
    this.#removedGroupNameSet = (props as { groupName?: unknown }).groupName !== undefined
    this.playwrightConfigPath = this.resolveContentFilePath(config.playwrightConfigPath)
    Session.registerConstruct(this)
    this.addSubscriptions()
    this.addPrivateLocationCheckAssignments()
  }

  describe (): string {
    return `PlaywrightCheck:${this.logicalId}`
  }

  protected configDefaultsGetter (props: PlaywrightCheckProps): ConfigDefaultsGetter<CheckConfigDefaults> {
    return makeConfigDefaultsGetter(
      props.group?.getCheckDefaults(),
      {
        ...Session.checkDefaults,
        // Not supported by Playwright checks; exclude from defaults.
        retryStrategy: undefined,
      },
    )
  }

  // Playwright tests retry through their own configuration.
  protected defaultRetryStrategy (): undefined {
    return undefined
  }

  // eslint-disable-next-line require-await
  protected async validateDoubleCheck (diagnostics: Diagnostics): Promise<void> {
    if (this.doubleCheck !== undefined) {
      diagnostics.add(new UnsupportedPropertyDiagnostic(
        'doubleCheck',
        new Error(
          `This property is not available in Playwright checks.`
          + `\n\n`
          + `Playwright tests have their own built-in retry mechanism that `
          + `should be configured in your Playwright configuration file `
          + `instead.`,
        ),
      ))
    }
  }

  // eslint-disable-next-line require-await
  protected async validateRetryStrategy (diagnostics: Diagnostics): Promise<void> {
    // Check if retryStrategy was passed (even though TypeScript should prevent it)
    if (this.retryStrategy) {
      diagnostics.add(new UnsupportedPropertyDiagnostic(
        'retryStrategy',
        new Error(
          `This property is not available in Playwright checks.`
          + `\n\n`
          + `Playwright tests have their own built-in retry mechanism that `
          + `should be configured in your Playwright configuration file `
          + `instead.`,
        ),
      ))
    }
  }

  protected async validateHeadlessMode (diagnostics: Diagnostics): Promise<void> {
    try {
      const playwrightConfig = await Session.loadFile<any>(this.playwrightConfigPath)

      if (playwrightConfig?.use?.headless === false) {
        diagnostics.add(new InvalidPropertyValueDiagnostic(
          'headless',
          new Error(
            `headless: false is not supported.`
            + `\n\n`
            + `Checkly runs all Playwright checks in headless mode. `
            + `Please remove this setting from your Playwright configuration, `
            + `or set it to true.`,
          ),
        ))
      }

      if (Array.isArray(playwrightConfig?.projects)) {
        for (const project of playwrightConfig.projects) {
          if (project?.use?.headless === false) {
            const projectName = project.name ? ` in project "${project.name}"` : ''
            diagnostics.add(new InvalidPropertyValueDiagnostic(
              'headless',
              new Error(
                `headless: false is not supported${projectName}.`
                + `\n\n`
                + `Checkly runs all Playwright checks in headless mode. `
                + `Please remove this setting from your Playwright configuration, `
                + `or set it to true.`,
              ),
            ))
          }
        }
      }
    } catch (err: any) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        'playwrightConfigPath',
        new Error(
          `Unable to parse Playwright config "${this.playwrightConfigPath}": ${err.message}`,
          { cause: err },
        ),
      ))
    }
  }

  protected async validateWebServerConfig (diagnostics: Diagnostics): Promise<void> {
    if (!Session.warnOnWebServerConfig) {
      return
    }

    try {
      const playwrightConfig = await Session.loadFile(this.playwrightConfigPath)

      if (playwrightConfig && typeof playwrightConfig === 'object' && 'webServer' in playwrightConfig) {
        diagnostics.add(new WarningDiagnostic({
          title: 'webServer configuration detected',
          message:
            `webServer configuration requires additional files. `
            + `Include all files needed to start the server (e.g., server scripts, config files) `
            + `by passing them via the --include flag.`,
        }))
      }
    } catch (err: any) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        'playwrightConfigPath',
        new Error(
          `Unable to parse Playwright config "${this.playwrightConfigPath}": ${err.message}`,
          { cause: err },
        ),
      ))
    }
  }

  protected validateBrowserInstallCommand (diagnostics: Diagnostics): void {
    const playwrightInstallPattern = /playwright\s+install/i

    const commands = [
      { name: 'installCommand', value: this.installCommand },
      { name: 'testCommand', value: this.testCommand },
    ]

    for (const { name, value } of commands) {
      if (value && playwrightInstallPattern.test(value)) {
        diagnostics.add(new WarningDiagnostic({
          title: 'Unnecessary browser installation detected',
          message:
            `The ${name} contains "playwright install" which is not needed. `
            + `Checkly automatically installs browsers based on your pwProjects configuration. `
            + `Consider removing the browser installation from ${name}.`,
        }))
        break
      }
    }
  }

  async validate (diagnostics: Diagnostics): Promise<void> {
    await super.validate(diagnostics)
    await this.#validateWorkspace(diagnostics)
    await this.validateRetryStrategy(diagnostics)

    try {
      await fs.access(this.playwrightConfigPath, fs.constants.R_OK)
      await this.validateWebServerConfig(diagnostics)
    } catch (err: any) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        'playwrightConfigPath',
        new Error(`Playwright config "${this.playwrightConfigPath}" does not exist: ${err.message}`, { cause: err }),
      ))
    }

    await this.validateHeadlessMode(diagnostics)
    this.validateBrowserInstallCommand(diagnostics)

    this.#validateGroupReferences(diagnostics)
    await this.#resolveEngine(diagnostics)
  }

  async #resolveEngine (diagnostics: Diagnostics): Promise<void> {
    if (!this.engine && Session.basePath) {
      Session.detectedEnginePromise ??= detectEngine(
        Session.basePath,
        Session.contextPath,
        Session.checkFilesDirectory ?? Session.basePath,
      ).then(e => e ?? null)
      const result = await Session.detectedEnginePromise
      if (result) {
        this.engine = result.engine
        if (result.engine !== undefined && result.nodeVersionSource !== undefined) {
          recordRequestedNodeVersion(this, { version: result.engine.version, source: result.nodeVersionSource })
        }
        const Diagnostic = result.engine
          ? SubstitutedPropertyValueDiagnostic
          : InvalidPropertyValueDiagnostic
        for (const notice of result.notices) {
          diagnostics.add(new Diagnostic(
            'engine',
            new Error(
              notice
              + '\n\n'
              + `Hint: The value was automatically detected from your `
              + `project's version files (.tool-versions, .bun-version or package.json engines.bun). `
              + `To override, set "engine" explicitly using Engine.node() `
              + `or Engine.bun().`),
          ))
        }
      }
    } else if (this.engine?.name === 'node') {
      // A check validated before keeps its source, a detected one included.
      if (requestedNodeVersion(this) !== undefined) {
        return
      }
      // Checkly resolves the version, or refuses it with a message that names
      // the check, so the CLI sends it as written.
      const source = this.#explicitNodeVersionSource(this.engine)
      const version = explicitNodeVersion(this.engine.version)
      if (version !== undefined && version !== this.engine.version) {
        this.engine = Engine.node(version)
      }
      // Checkly refuses an engine without a usable version. It gets no
      // Node.js line.
      if (version) {
        recordRequestedNodeVersion(this, { version, source })
      }
    } else if (this.engine) {
      const res = await resolveEngineVersion(this.engine.version, this.engine.name)
      const Diagnostic = res.denied
        ? InvalidPropertyValueDiagnostic
        : SubstitutedPropertyValueDiagnostic
      for (const notice of res.notices) {
        diagnostics.add(new Diagnostic('engine', new Error(notice)))
      }
      if (res.denied) {
        this.engine = undefined
      } else if (res.version !== this.engine.version) {
        this.engine = Engine.bun(res.version)
      }
    }
  }

  /**
   * `Engine.node()` and the file that sets the version: the caller of
   * `Engine.node()`, the Checkly config file for an engine written there as a
   * plain object, or else the file that declares the check.
   */
  #explicitNodeVersionSource (engine: EngineConfig): string {
    const file = Session.relativeCheckFilePath(engineDeclaringFile(engine) ?? this.checkFileAbsolutePath)
    return file === undefined ? 'Engine.node()' : `Engine.node() in ${file}`
  }

  // eslint-disable-next-line require-await
  async #validateWorkspace (diagnostics: Diagnostics): Promise<void> {
    const workspace = Session.workspace
    if (workspace.isOk()) {
      const lockfile = workspace.ok().lockfile
      if (lockfile.isErr()) {
        diagnostics.add(new UnsatisfiedLocalPrerequisitesDiagnostic(new Error(
          `A lockfile is required for Playwright checks, but none could be `
          + `detected.`
          + '\n\n'
          + `Cause: ${lockfile.err().message}`,
        )))
      }
    } else if (workspace.isErr()) {
      diagnostics.add(new UnsatisfiedLocalPrerequisitesDiagnostic(new Error(
        `A workspace is required for Playwright checks, but none could be `
        + `detected.`
        + '\n\n'
        + `Cause: ${workspace.err().message}`,
      )))
    }
  }

  #validateGroupReferences (diagnostics: Diagnostics): void {
    if (this.#removedGroupNameSet) {
      diagnostics.add(new RemovedPropertyDiagnostic(
        'groupName',
        new Error(
          `Use the "group" property with the group construct instead, e.g. `
          + `replace "groupName: 'My Group'" with "group: myGroup".`,
        ),
      ))
    }
  }

  getSourceFile () {
    return this.__checkFilePath
  }

  static buildTestCommand (
    testCommand: string, playwrightConfigPath: string, playwrightProject?: string[], playwrightTag?: string[],
  ) {
    const quotedPath = shellQuote(playwrightConfigPath)
    const projectArg = playwrightProject?.length ? ' --project ' + playwrightProject.map(p => shellQuote(p)).join(' ') : ''
    const tagArg = playwrightTag?.length ? ' --grep ' + shellQuote(playwrightTag.join('|')) : ''
    return `${testCommand} --config ${quotedPath}${projectArg}${tagArg}`
  }

  async bundle (bundler: Bundler): Promise<PlaywrightCheckBundle> {
    const {
      browsers,
      playwrightVersion,
      relativePlaywrightConfigPath,
      workingDir,
      files,
      importedPackages,
    } = await Session.getPlaywrightProjectBundler().bundle(this.playwrightConfigPath, this.include ?? [])

    bundler.registerFiles(...files)

    // Code that loads `checkly` at run time needs it installed on the
    // runner, so it must not be pruned from the bundled manifests.
    if (importedPackages.includes('checkly')) {
      bundler.markChecklyUsed()
    }

    const testCommand = PlaywrightCheck.buildTestCommand(
      this.testCommand ?? PlaywrightCheck.defaultTestCommand(),
      relativePlaywrightConfigPath,
      this.pwProjects,
      this.pwTags,
    )

    return new PlaywrightCheckBundle(this, {
      codeBundlePath: bundler.marker,
      codeBundleSha256: bundler.codeBundleSha256,
      browsers,
      cacheHash: bundler.cacheHash,
      playwrightVersion,
      testCommand,
      installCommand: this.installCommand,
      workingDir,
    })
  }

  /** The test command a suite runs when none is given: the package manager's `playwright test`. */
  static defaultTestCommand (): string {
    return Session.packageManager.execCommand(['playwright', 'test']).unsafeDisplayCommand
  }

  synthesize () {
    return {
      ...super.synthesize(),
      checkType: 'PLAYWRIGHT',
      ...this.engine ? { engine: this.engine.name, engineVersion: this.engine.version } : {},
    }
  }
}
