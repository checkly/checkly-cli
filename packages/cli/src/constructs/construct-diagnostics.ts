import { Construct } from './construct.js'
import { Diagnostic, Diagnostics, ErrorDiagnostic, WarningDiagnostic } from './diagnostics.js'

export class InvalidPropertyValueDiagnostic extends ErrorDiagnostic {
  property: string

  constructor (property: string, error: Error) {
    super({
      title: `Invalid property value`,
      message:
        `The value provided for property "${property}" is not valid.`
        + `\n\n`
        + `Reason: ${error.message}`,
      error,
    })

    this.property = property
  }
}

/**
 * A construct that uses an integration the account's plan doesn't include.
 */
export class IntegrationNotEntitledDiagnostic extends ErrorDiagnostic {
  integrationName: string

  constructor (integrationName: string, accountId: string | undefined) {
    const error = new Error(
      `This feature uses ${integrationName}, which your plan doesn't include.`,
    )
    super({
      title: `Integration not included in your plan`,
      message:
        `${error.message}`
        + `\n\n`
        + `Hint: Upgrade your plan at https://app.checklyhq.com/accounts/${accountId}/billing,`
        + ` or stop using ${integrationName} in your project.`,
      error,
    })

    this.integrationName = integrationName
  }
}

export class SubstitutedPropertyValueDiagnostic extends WarningDiagnostic {
  property: string

  constructor (property: string, error: Error) {
    super({
      title: `Substitution of property value`,
      message:
        `The value of property "${property}" was substituted with another value.`
        + `\n\n`
        + `Reason: ${error.message}`,
    })

    this.property = property
  }
}

export class RequiredPropertyDiagnostic extends ErrorDiagnostic {
  property: string

  constructor (property: string, error: Error) {
    super({
      title: `Missing required property`,
      message:
        `Property "${property}" is required and must be set.`
        + `\n\n`
        + `Reason: ${error.message}`,
      error,
    })

    this.property = property
  }
}

export class ConflictingPropertyDiagnostic extends ErrorDiagnostic {
  property1: string
  property2: string

  constructor (property1: string, property2: string, error: Error) {
    super({
      title: `Conflicting property`,
      message:
        `Property "${property1}" cannot be set when "${property2}" is set.`
        + `\n\n`
        + `Hint: ${error.message}`,
      error,
    })

    this.property1 = property1
    this.property2 = property2
  }
}

export class DeprecatedPropertyDiagnostic extends WarningDiagnostic {
  property: string

  constructor (property: string, error: Error) {
    super({
      title: `Use of deprecated property`,
      message:
        `Property "${property}" is deprecated and will eventually be removed.`
        + `\n\n`
        + `Hint: ${error.message}`,
    })

    this.property = property
  }
}

export class RemovedPropertyDiagnostic extends ErrorDiagnostic {
  property: string

  constructor (property: string, error: Error) {
    super({
      title: `Use of removed property`,
      message:
        `Property "${property}" has been removed.`
        + `\n\n`
        + `Hint: ${error.message}`,
      error,
    })

    this.property = property
  }
}

export class UnsupportedPropertyDiagnostic extends ErrorDiagnostic {
  property: string

  constructor (property: string, error: Error) {
    super({
      title: `Use of unsupported property`,
      message:
        `Property "${property}" is not supported.`
        + `\n\n`
        + `Reason: ${error.message}`,
      error,
    })

    this.property = property
  }
}

/**
 * How bad an unknown property or unexpected value is: an error, a warning, or
 * one that `checkly validate` fails on while the command at hand only warns,
 * see `Session.failOnUnknownProperties`.
 */
export type PropertySeverity = 'error' | 'validate-error' | 'warning'

function severityNote (severity: PropertySeverity): string {
  return severity === 'validate-error' ? `\n\nNote: "checkly validate" reports this as an error.` : ''
}

/** A property the construct or config does not have. */
export class UnknownPropertyDiagnostic extends Diagnostic {
  property: string
  #fatal: boolean

  constructor (property: string, options: { owner: string, suggestion?: string, severity: PropertySeverity }) {
    super({
      title: `Unknown property`,
      message:
        `Property "${property}" does not exist in ${options.owner}, so it may have no effect.`
        + (options.suggestion ? `\n\nHint: Did you mean "${options.suggestion}"?` : '')
        + severityNote(options.severity),
    })

    this.property = property
    this.#fatal = options.severity === 'error'
  }

  isFatal (): boolean {
    return this.#fatal
  }

  isBenign (): boolean {
    return false
  }
}

/** A value of a kind the property does not take. */
export class UnexpectedPropertyValueDiagnostic extends Diagnostic {
  property: string
  #fatal: boolean

  constructor (property: string, options: { reason: string, severity: PropertySeverity }) {
    super({
      title: `Unexpected property value`,
      message:
        `The value provided for property "${property}" is not supported.`
        + `\n\n`
        + `Reason: ${options.reason}`
        + severityNote(options.severity),
    })

    this.property = property
    this.#fatal = options.severity === 'error'
  }

  isFatal (): boolean {
    return this.#fatal
  }

  isBenign (): boolean {
    return false
  }
}

export class DeprecatedConstructDiagnostic extends WarningDiagnostic {
  construct: string

  constructor (construct: string, error: Error) {
    super({
      title: `Use of deprecated Construct`,
      message:
        `Construct "${construct}" is deprecated and will eventually be removed.`
        + `\n\n`
        + `Hint: ${error.message}`,
    })

    this.construct = construct
  }
}

export class MissingRunLocationDiagnostic extends WarningDiagnostic {
  constructor () {
    super({
      title: `Check has no location`,
      message:
        `The check has no "locations" or "privateLocations", so it will run in a location chosen by Checkly.`
        + `\n\n`
        + `Hint: Set "locations" or "privateLocations" on the check or on its group, or set a default `
        + `with "checks.locations" or "checks.privateLocations" in checkly.config.ts.`,
    })
  }
}

export class UnsupportedRuntimeFeatureDiagnostic extends ErrorDiagnostic {
  runtimeId: string

  constructor (runtimeId: string, error: Error) {
    super({
      title: `Use of unsupported runtime feature`,
      message:
        `Runtime "${runtimeId}" does not support the requested feature.`
        + `\n\n`
        + `Missing feature: ${error.message}`,
      error,
    })

    this.runtimeId = runtimeId
  }
}

export class UnsatisfiedLocalPrerequisitesDiagnostic extends ErrorDiagnostic {
  constructor (error: Error) {
    super({
      title: `Unsatisfied local prerequisites`,
      message:
        `Local environment does not satisfy the prerequisites for this `
        + `functionality.`
        + `\n\n`
        + `Cause: ${error.message}`,
      error,
    })
  }
}

export class ConstructDiagnostic extends Diagnostic {
  underlying: Diagnostic

  constructor (construct: Construct, underlying: Diagnostic) {
    super({
      title: `[${construct.describe()}] ${underlying.title}`,
      message: underlying.message,
    })

    this.underlying = underlying
  }

  isFatal (): boolean {
    return this.underlying.isFatal()
  }

  isBenign (): boolean {
    return this.underlying.isBenign()
  }
}

export class ConstructDiagnostics extends Diagnostics {
  construct: Construct

  constructor (construct: Construct) {
    super()
    this.construct = construct
  }

  add (diagnostic: Diagnostic): void {
    super.add(new ConstructDiagnostic(this.construct, diagnostic))
  }
}
