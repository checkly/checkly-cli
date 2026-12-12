import { Codegen, Context, ImportSafetyViolation, namedReference } from './internal/codegen/index.js'
import { decl, expr, GeneratedFile, ident, object, ObjectValueBuilder, Program, Value } from '../sourcegen/index.js'
import { AlertEscalationResource, hasEscalationPolicy, valueForAlertEscalation } from './alert-escalation-policy-codegen.js'
import { ApiCheckDefaultConfig } from './api-check.js'
import { valueForAssertion } from './api-assertion-codegen.js'
import { EnvironmentVariable } from './environment-variable.js'
import { FrequencyResource, valueForFrequency } from './frequency-codegen.js'
import { valueForKeyValuePair } from './key-value-pair-codegen.js'
import { RetryStrategyResource, valueForRetryStrategy } from './retry-strategy-codegen.js'
import { valueForPrivateLocationReference } from './private-location-codegen.js'
import { valueForAlertChannelFromId } from './alert-channel-codegen.js'
import { isRetiredRegion } from '../helpers/constants.js'

export interface BrowserCheckConfigResource {
  testMatch: string | string[]
  frequency?: FrequencyResource
}

export interface MultiStepCheckConfigResource {
  testMatch: string | string[]
  frequency?: FrequencyResource
}

export interface CheckGroupResource {
  id: number
  name: string
  activated?: boolean
  muted?: boolean
  doubleCheck?: boolean | null
  runtimeId?: string | null
  locations?: string[]
  tags?: string[]
  concurrency?: number
  // This is a virtual property that doesn't exist in the backend. However,
  // it may be useful for advanced purposes in the CLI.
  frequency?: FrequencyResource
  environmentVariables?: EnvironmentVariable[]
  // This is a virtual property that doesn't exist in the backend. However,
  // it may be useful for advanced purposes in the CLI.
  browserChecks?: BrowserCheckConfigResource
  // This is a virtual property that doesn't exist in the backend. However,
  // it may be useful for advanced purposes in the CLI.
  multiStepChecks?: MultiStepCheckConfigResource
  alertSettings?: AlertEscalationResource | null
  useGlobalAlertSettings?: boolean | null
  localSetupScript?: string
  setupSnippetId?: number | null
  localTearDownScript?: string
  tearDownSnippetId?: number | null
  apiCheckDefaults?: ApiCheckDefaultConfig
  retryStrategy?: RetryStrategyResource | 'FALLBACK'
  runParallel?: boolean | null
}

function buildCheckGroupProps (
  program: Program,
  genfile: GeneratedFile,
  builder: ObjectValueBuilder,
  resource: CheckGroupResource,
  context: Context,
): void {
  builder.string('name', resource.name)

  // A prop the code being rendered spells out is generated whatever its value.
  if (resource.activated != null && (resource.activated === false || context.spelledOut('activated'))) {
    builder.boolean('activated', resource.activated)
  }

  if (resource.muted != null && (resource.muted === true || context.spelledOut('muted'))) {
    builder.boolean('muted', resource.muted)
  }

  // Always generated when the row carries it: the value a deploy stores for
  // a group that leaves it unset (3, the deploy schema's default) differs
  // from the column's own default (1), so there is no single value that
  // omitting it would reproduce.
  if (resource.concurrency !== undefined && resource.concurrency !== null) {
    builder.number('concurrency', resource.concurrency)
  }

  if (resource.runtimeId) {
    builder.string('runtimeId', resource.runtimeId)
  }

  if (resource.locations) {
    /** A retired location no longer type-checks or validates; see buildCheckProps. */
    const locations = resource.locations.filter(location => !isRetiredRegion(location))
    if (locations.length > 0) {
      builder.array('locations', builder => {
        for (const location of locations) {
          builder.string(location)
        }
      })
    }
  }

  const privateLocationIds = (() => {
    try {
      return context.lookupCheckGroupPrivateLocations(resource.id)
    } catch {
      return
    }
  })()

  if (privateLocationIds !== undefined) {
    builder.array('privateLocations', builder => {
      for (const privateLocationId of privateLocationIds) {
        builder.value(valueForPrivateLocationReference(genfile, privateLocationId, context))
      }
    })
  }

  if (resource.tags) {
    const tags = resource.tags
    if (tags.length > 0) {
      builder.array('tags', builder => {
        for (const tag of tags) {
          builder.string(tag)
        }
      })
    }
  }

  if (resource.frequency !== undefined) {
    builder.value('frequency', valueForFrequency(genfile, resource.frequency))
  }

  if (resource.environmentVariables) {
    const variables = resource.environmentVariables
    if (variables.length > 0) {
      builder.array('environmentVariables', builder => {
        for (const variable of variables) {
          builder.value(valueForKeyValuePair(program, genfile, context, variable, 'environmentVariables'))
        }
      })
    }
  }

  const alertChannelIds = (() => {
    try {
      return context.lookupCheckGroupAlertChannels(resource.id)
    } catch {
      return
    }
  })()

  if (alertChannelIds !== undefined) {
    builder.array('alertChannels', builder => {
      for (const alertChannelId of alertChannelIds) {
        try {
          const alertChannelVariable = context.lookupAlertChannel(alertChannelId)
          const id = context.importVariable(alertChannelVariable, genfile)
          builder.value(id)
        } catch {
          try {
            const alertChannelVariable = context.lookupFriendAlertChannel(alertChannelId)
            const id = context.importFriendVariable(alertChannelVariable, genfile)
            builder.value(id)
          } catch {
            builder.value(valueForAlertChannelFromId(
              genfile,
              alertChannelId,
              context.referencedName('alert-channel', alertChannelId),
            ))
          }
        }
      }
    })
  }

  if (resource.useGlobalAlertSettings === true) {
    builder.string('alertEscalationPolicy', 'global')
  } else if (resource.useGlobalAlertSettings === false) {
    // The column defaults to an empty object, so a group flagged as owning a
    // policy may hold none. Nothing is generated for it: the group then
    // deploys without a flag, meaning its checks keep their own policies,
    // which is all an empty group policy ever amounted to.
    if (hasEscalationPolicy(resource.alertSettings)) {
      builder.value('alertEscalationPolicy', valueForAlertEscalation(genfile, resource.alertSettings))
    }
  }

  if (resource.browserChecks) {
    const config = resource.browserChecks
    builder.object('browserChecks', builder => {
      if (Array.isArray(config.testMatch)) {
        builder.array('testMatch', builder => {
          for (const match of config.testMatch) {
            builder.string(match)
          }
        })
      } else {
        builder.string('testMatch', config.testMatch)
      }

      // Only frequency is handled by the construct.
      if (config.frequency !== undefined) {
        builder.value('frequency', valueForFrequency(genfile, config.frequency))
      }
    })
  }

  if (resource.multiStepChecks) {
    const config = resource.multiStepChecks
    builder.object('multiStepChecks', builder => {
      if (Array.isArray(config.testMatch)) {
        builder.array('testMatch', builder => {
          for (const match of config.testMatch) {
            builder.string(match)
          }
        })
      } else {
        builder.string('testMatch', config.testMatch)
      }

      // Only frequency is handled by the construct.
      if (config.frequency !== undefined) {
        builder.value('frequency', valueForFrequency(genfile, config.frequency))
      }
    })
  }

  if (resource.localSetupScript) {
    builder.string('localSetupScript', resource.localSetupScript)
  }

  if (resource.localTearDownScript) {
    builder.string('localTearDownScript', resource.localTearDownScript)
  }

  if (resource.apiCheckDefaults) {
    const config = resource.apiCheckDefaults
    const value = object(builder => {
      if (config.url) {
        builder.string('url', config.url)
      }

      if (config.headers) {
        const headers = config.headers
        if (headers.length > 0) {
          builder.array('headers', builder => {
            for (const header of headers) {
              builder.value(valueForKeyValuePair(program, genfile, context, header, 'apiCheckDefaults.headers'))
            }
          })
        }
      }

      if (config.queryParameters) {
        const params = config.queryParameters
        if (params.length > 0) {
          builder.array('queryParameters', builder => {
            for (const param of params) {
              builder.value(valueForKeyValuePair(program, genfile, context, param, 'apiCheckDefaults.queryParameters'))
            }
          })
        }
      }

      if (config.basicAuth) {
        const basicAuth = config.basicAuth
        // Either field alone is a credential the construct must keep; only
        // the empty pair is the construct's own default.
        if (basicAuth.username !== '' || basicAuth.password !== '' || context.spelledOut('apiCheckDefaults.basicAuth')) {
          builder.object('basicAuth', builder => {
            builder.string('username', basicAuth.username)
            builder.string('password', basicAuth.password)
          })
        }
      }

      if (config.assertions) {
        const assertions = config.assertions
        if (assertions.length > 0) {
          builder.array('assertions', builder => {
            for (const assertion of assertions) {
              builder.value(valueForAssertion(genfile, assertion))
            }
          })
        }
      }
    })

    if (!value.isEmpty()) {
      builder.value('apiCheckDefaults', value)
    }
  }

  if (resource.retryStrategy !== 'FALLBACK') {
    builder.value('retryStrategy', valueForRetryStrategy(
      genfile,
      resource.retryStrategy,
      context.spelledOutUnder('retryStrategy'),
    ))
  }

  if (resource.runParallel !== undefined && resource.runParallel !== null) {
    builder.boolean('runParallel', resource.runParallel)
  }
}

const construct = 'CheckGroupV2'

/**
 * A `fromId()` reference, with the resource's name as a trailing comment
 * when it is known (see `namedReference`).
 */
export function valueForCheckGroupFromId (genfile: GeneratedFile, physicalId: number, name?: string): Value {
  genfile.namedImport(construct, 'checkly/constructs')

  return namedReference(expr(ident(construct), builder => {
    builder.member(ident('fromId'))
    builder.call(builder => {
      builder.number(physicalId)
    })
  }), name)
}

/**
 * A check group as the generated code refers to it: the variable of one
 * generated in the same run, else the export of one the project already
 * declares, else a `fromId()` reference.
 */
export function valueForCheckGroupReference (
  genfile: GeneratedFile,
  physicalId: number,
  context: Context,
): Value {
  try {
    const groupVariable = context.lookupCheckGroup(physicalId)
    return context.importVariable(groupVariable, genfile)
  } catch {
    try {
      const groupVariable = context.lookupFriendCheckGroup(physicalId)
      return context.importFriendVariable(groupVariable, genfile)
    } catch {
      return valueForCheckGroupFromId(genfile, physicalId, context.referencedName('check-group', physicalId))
    }
  }
}

export class CheckGroupCodegen extends Codegen<CheckGroupResource> {
  validateSafety (resource: CheckGroupResource) {
    if (resource.setupSnippetId) {
      throw new ImportSafetyViolation(`Conversion of Check Group setup/teardown snippets is not supported.`)
    }

    if (resource.tearDownSnippetId) {
      throw new ImportSafetyViolation(`Conversion of Check Group setup/teardown snippets is not supported.`)
    }
  }

  describe (resource: CheckGroupResource): string {
    return `Check Group: ${resource.name}`
  }

  prepare (logicalId: string, resource: CheckGroupResource, context: Context): void {
    this.validateSafety(resource)

    const filename = context.constructFilePath('resources/check-group', resource.name, {
      isolate: true,
      unique: true,
    })

    context.registerCheckGroup(
      resource.id,
      resource.name,
      this.program.generatedConstructFile(filename.fullPath),
    )
  }

  gencode (logicalId: string, resource: CheckGroupResource, context: Context): void {
    this.validateSafety(resource)

    const { id, file } = context.lookupCheckGroup(resource.id)

    file.namedImport(construct, 'checkly/constructs')

    file.section(decl(id, builder => {
      builder.variable(expr(ident(construct), builder => {
        builder.new(builder => {
          builder.string(logicalId)
          builder.object(builder => {
            buildCheckGroupProps(this.program, file, builder, resource, context)
          })
        })
      }))

      builder.export()
    }))
  }
}
