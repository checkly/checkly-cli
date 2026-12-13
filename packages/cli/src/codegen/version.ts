import semver from 'semver'

import type { GeneratedConstructFile } from './generate.js'

/**
 * The first `checkly` release that exports each name the codegen imports
 * from `checkly`, `checkly/constructs` or `checkly/util`.
 *
 * Read from the repository's release tags: the earliest tag whose entry
 * module exports the name, raised to the next release published to npm
 * (5.0.0 was never published, so its names start at 5.0.1). Releases before
 * 4.0.0 were published as `@checkly/cli`; the `checkly` package's 1.x to
 * 3.x versions are an unrelated earlier package, so 4.0.0 is the floor.
 *
 * Add a name here when a codegen starts importing it (a test checks that
 * every name a codegen imports has an entry).
 */
export const CHECKLY_VERSION_BY_IMPORTED_NAME: Readonly<Record<string, string>> = {
  // checkly
  defineConfig: '4.0.0',

  // checkly/util
  secret: '5.4.0',

  // checkly/constructs
  ApiCheck: '4.0.0',
  AssertionBuilder: '4.0.0',
  BrowserCheck: '4.0.0',
  EmailAlertChannel: '4.0.0',
  Frequency: '4.0.0',
  OpsgenieAlertChannel: '4.0.0',
  PagerdutyAlertChannel: '4.0.0',
  SlackAlertChannel: '4.0.0',
  SmsAlertChannel: '4.0.0',
  WebhookAlertChannel: '4.0.0',
  AlertChannel: '4.0.9',
  Dashboard: '4.0.9',
  MaintenanceWindow: '4.0.9',
  PrivateLocation: '4.0.9',
  PhoneCallAlertChannel: '4.0.11',
  RetryStrategyBuilder: '4.1.0',
  MultiStepCheck: '4.3.0',
  AlertEscalationBuilder: '4.6.0',
  TcpAssertionBuilder: '4.19.0',
  IncidentioAlertChannel: '5.0.1',
  MSTeamsAlertChannel: '5.0.1',
  TelegramAlertChannel: '5.0.1',
  StatusPage: '5.2.0',
  // The class is from 5.2.0; `StatusPageService.fromId()`, which a
  // generated reference calls, from 5.4.0.
  StatusPageService: '5.4.0',
  PlaywrightCheck: '5.5.0',
  CheckGroupV2: '6.0.0',
  HeartbeatMonitor: '6.1.0',
  TcpMonitor: '6.1.0',
  UrlAssertionBuilder: '6.1.0',
  UrlMonitor: '6.1.0',
  DnsAssertionBuilder: '6.9.0',
  DnsMonitor: '6.9.0',
  IcmpAssertionBuilder: '7.1.0',
  IcmpMonitor: '7.1.0',
  Engine: '8.1.0',
  SlackAppAlertChannel: '8.2.0',
  GrpcAssertionBuilder: '8.15.0',
  GrpcMonitor: '8.15.0',
  SslAssertionBuilder: '8.15.0',
  SslMonitor: '8.15.0',
  TracerouteAssertionBuilder: '8.15.0',
  TracerouteMonitor: '8.15.0',
  StatusPageV3: '9.0.0',
  StatusPageV3AutomationRule: '9.0.0',
  StatusPageV3Component: '9.0.0',
  RootlyAlertChannel: '10.6.0',
}

/** The release no generated file can do with less than: the `checkly` package's first. */
const FLOOR = '4.0.0'

/**
 * The first `checkly` release whose `checkly deploy` and `checkly validate`
 * report a blank alert channel credential as an empty property of that
 * channel (`AlertChannel.earlyValidateSecrets`). Code that reads a channel
 * field with `process.env.NAME ?? ''`
 * (`GenerateOptions.secretEnvironmentVariables`) loads on older releases
 * too, but there an unset variable surfaces only as the API's validation
 * error for the whole deploy. Not part of `minimumChecklyVersion`, which is
 * about loading the code; a caller that names variables can state this
 * release beside it.
 *
 * @experimental See the `checkly/codegen` entry.
 */
export const BLANK_CREDENTIAL_REPORT_VERSION = '10.7.0'

// `import { A, B as C } from 'checkly/constructs'`, across lines, as
// sourcegen renders named imports (it writes no type-only imports).
const CHECKLY_IMPORT = /import\s*\{([^}]*)\}\s*from\s*['"](checkly(?:\/constructs|\/util)?)['"]/g

/**
 * The lowest `checkly` release the generated files can be loaded with: the
 * highest of the releases that introduced each name they import from
 * `checkly`, `checkly/constructs` or `checkly/util`
 * (`CHECKLY_VERSION_BY_IMPORTED_NAME`), and at least 4.0.0, as a version
 * without a range operator (`9.0.0`). How a release reports a credential
 * read from an unset variable is not counted: see
 * `BLANK_CREDENTIAL_REPORT_VERSION`. Only files the codegen
 * wrote are read: a file copied as stored (`GeneratedConstructFile.verbatim`,
 * a user's script or snippet) is skipped, whatever it imports.
 *
 * Only names are versioned, not the props, methods or values the code passes
 * them: a construct prop added after its class (a newer check property, an
 * alert channel option) is not accounted for, so a project on the returned
 * release may still reject a generated file that uses one.
 *
 * @experimental See the `checkly/codegen` entry: intended for Checkly's own
 * services, and not covered by semver guarantees until stated otherwise.
 *
 * @throws Error if a file imports a name the table does not know, which
 * means a codegen imports a name nobody has dated yet.
 */
export function minimumChecklyVersion (files: readonly GeneratedConstructFile[]): string {
  let minimum = FLOOR
  for (const file of files) {
    if (file.verbatim === true) {
      continue
    }
    for (const match of file.content.matchAll(CHECKLY_IMPORT)) {
      const [, names, from] = match
      for (const item of names.split(',')) {
        const specifier = item.trim()
        if (specifier === '') {
          continue
        }
        // The imported name, not a local alias (`A as B`).
        const name = specifier.split(/\s+as\s+/)[0].trim()
        const version = Object.hasOwn(CHECKLY_VERSION_BY_IMPORTED_NAME, name)
          ? CHECKLY_VERSION_BY_IMPORTED_NAME[name]
          : undefined
        if (version === undefined) {
          throw new Error(`No known checkly release for '${name}', imported from '${from}' by '${file.path}'`)
        }
        if (semver.gt(version, minimum)) {
          minimum = version
        }
      }
    }
  }
  return minimum
}
