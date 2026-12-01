import { array, GeneratedFile, NullValue, NumberValue, object, StringValue, BooleanValue, Value } from '../sourcegen/index.js'
import { quote } from '../sourcegen/string.js'
import { valueForMcpAssertion } from './mcp-assertion-codegen.js'
import { McpConfig, McpKeyValue, McpRequest, McpStep } from './mcp-request.js'

/**
 * The request of an MCP check as construct source. Defaults are left out;
 * tool names, arguments and other text from the MCP server are written as
 * escaped literals, never as code.
 */
export function valueForMcpRequest (genfile: GeneratedFile, request: McpRequest): Value {
  return object(builder => {
    builder.string('url', request.url)

    const headers = request.headers ?? []
    if (headers.length > 0) {
      builder.array('headers', builder => {
        for (const header of headers) {
          builder.value(valueForMcpKeyValue(header))
        }
      })
    }

    const queryParameters = request.queryParameters ?? []
    if (queryParameters.length > 0) {
      builder.array('queryParameters', builder => {
        for (const param of queryParameters) {
          builder.value(valueForMcpKeyValue(param))
        }
      })
    }

    const assertions = request.assertions ?? []
    if (assertions.length > 0) {
      builder.array('assertions', builder => {
        for (const assertion of assertions) {
          builder.value(valueForMcpAssertion(genfile, assertion))
        }
      })
    }

    builder.value('mcpConfig', valueForMcpConfig(genfile, request.mcpConfig))
  })
}

/**
 * A locked value is never read back: it is written as `value: null` with
 * `redacted: true`, which a deploy reads as "keep the value stored in Checkly".
 */
function valueForMcpKeyValue (item: McpKeyValue): Value {
  return object(builder => {
    builder.string('key', item.key)
    if (item.locked === true && (item.value === null || item.redacted === true)) {
      builder.null('value')
      builder.boolean('locked', true)
      builder.boolean('redacted', true)
      return
    }
    builder.string('value', item.value ?? '')
    if (item.locked === true) {
      builder.boolean('locked', true)
    }
  })
}

function valueForMcpConfig (genfile: GeneratedFile, config: McpConfig): Value {
  return object(builder => {
    if (config.protocolVersion !== undefined && config.protocolVersion !== 'LATEST') {
      builder.string('protocolVersion', config.protocolVersion)
    }

    if (config.downgradePolicy !== undefined && config.downgradePolicy !== 'FAIL') {
      builder.string('downgradePolicy', config.downgradePolicy)
    }

    if (config.oauth?.connection) {
      const connection = config.oauth.connection
      builder.object('oauth', builder => {
        builder.string('connection', connection)
      })
    }

    if (config.authEnforcement === true) {
      builder.boolean('authEnforcement', true)
    }

    if (config.drift?.mode !== undefined && config.drift.mode !== 'WARN') {
      const mode = config.drift.mode
      builder.object('drift', builder => {
        builder.string('mode', mode)
      })
    }

    if (config.stepTimeoutSeconds !== undefined && config.stepTimeoutSeconds !== 15) {
      builder.number('stepTimeoutSeconds', config.stepTimeoutSeconds)
    }

    builder.array('steps', builder => {
      for (const step of config.steps ?? []) {
        builder.value(valueForMcpStep(genfile, step))
      }
    })
  })
}

function valueForMcpStep (genfile: GeneratedFile, step: McpStep): Value {
  return object(builder => {
    builder.string('key', step.key)

    if (step.name) {
      builder.string('name', step.name)
    }

    builder.string('operation', step.operation)

    if (step.toolName) {
      builder.string('toolName', step.toolName)
    }

    if (step.arguments && Object.keys(step.arguments).length > 0) {
      builder.value('arguments', jsonLiteral(step.arguments))
    }

    const assertions = step.assertions ?? []
    if (assertions.length > 0) {
      builder.array('assertions', builder => {
        for (const assertion of assertions) {
          builder.value(valueForMcpAssertion(genfile, assertion))
        }
      })
    }

    const extract = step.extract ?? []
    if (extract.length > 0) {
      builder.array('extract', builder => {
        for (const item of extract) {
          builder.object(builder => {
            builder.string('variable', item.variable)
            builder.string('source', item.source)
            if (item.property != null) {
              builder.string('property', item.property)
            }
            if (item.regex != null) {
              builder.string('regex', item.regex)
            }
          })
        }
      })
    }

    if (step.allowSideEffects === true) {
      builder.boolean('allowSideEffects', true)
    }
  })
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/

/**
 * A property key as object-literal source. `__proto__` is computed: written
 * plainly or quoted, it would set the prototype instead of a key.
 */
function codeKey (key: string): string {
  if (key === '__proto__') {
    return `['__proto__']`
  }
  return IDENTIFIER.test(key) ? key : quote(key)
}

/** A JSON value (tool arguments, as stored) as a literal: keys quoted where needed, strings escaped. */
function jsonLiteral (value: unknown): Value {
  if (value === null || value === undefined) {
    return new NullValue()
  }
  switch (typeof value) {
    case 'string':
      return new StringValue(value)
    case 'number':
      return new NumberValue(value)
    case 'boolean':
      return new BooleanValue(value)
  }
  if (Array.isArray(value)) {
    return array(builder => {
      for (const item of value) {
        builder.value(jsonLiteral(item))
      }
    })
  }
  return object(builder => {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      builder.value(codeKey(key), jsonLiteral(item))
    }
  })
}
