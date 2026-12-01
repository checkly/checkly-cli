import fs from 'node:fs/promises'

import { RuntimeCheck, RuntimeCheckProps } from './check.js'
import { ApiCheck } from './api-check.js'
import { Content, Entrypoint, isContent, isEntrypoint } from './construct.js'
import { Diagnostics, WarningDiagnostic } from './diagnostics.js'
import { InvalidPropertyValueDiagnostic, UnsupportedPropertyDiagnostic } from './construct-diagnostics.js'
import { validateResponseTimes } from './internal/common-diagnostics.js'
import { Session } from './session.js'
import { McpCheckBundle, McpCheckBundleProps } from './mcp-check-bundle.js'
import { MCP_CONTENT_ASSERTION_SOURCES, McpCheckAssertion, McpStepAssertion } from './mcp-assertion.js'
import { McpConfig, McpKeyValue, McpRequest, McpStep } from './mcp-request.js'
import { Bundler } from '../services/check-parser/bundler.js'

// Sent for a value the code leaves unset. Each must equal the default the API
// applies to MCP checks: a change of an API default has to be made here too.
const DEFAULT_DEGRADED_RESPONSE_TIME = 5000
const DEFAULT_MAX_RESPONSE_TIME = 20000
const DEFAULT_STEP_TIMEOUT_SECONDS = 15

// The conversation has a 60 s deadline, so the API takes response time limits up to 60 s for MCP.
const MAX_RESPONSE_TIME_LIMIT = 60_000

const MIN_STEPS = 1
const MAX_STEPS = 20
const STEP_KEY_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/
const EXTRACT_VARIABLE_PATTERN = /^[A-Z_][A-Z0-9_]*$/
const TEMPLATE_VARIABLE = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g

// Headers that never make a check credentialed. Any other header, any query
// parameter, any setup script and an OAuth connection do.
const NON_CREDENTIAL_HEADERS = new Set(['accept', 'accept-language', 'user-agent', 'cache-control'])

const STEP_ASSERTION_SOURCES: Record<McpStep['operation'], ReadonlySet<string>> = {
  LIST_TOOLS: new Set(['MCP_TOOL_LIST', 'RESPONSE_TIME']),
  CALL_TOOL: new Set(['MCP_RESULT_TEXT', 'MCP_STRUCTURED_CONTENT', 'MCP_RESULT', 'RESPONSE_TIME']),
}

export interface McpCheckProps extends RuntimeCheckProps {
  /**
   * The MCP endpoint, its credentials and the steps the check runs.
   */
  request: McpRequest
  /**
   * Node.js code to run before the steps. It may change the request (url,
   * headers, query parameters, step arguments), e.g. to mint a token.
   */
  setupScript?: Content | Entrypoint
  /**
   * Node.js code to run after the steps. It cannot change the results.
   */
  tearDownScript?: Content | Entrypoint
  /**
   * The response time in milliseconds (handshake plus steps) where the check
   * is considered degraded.
   *
   * @defaultValue 5000
   * @minimum 0
   * @maximum 60000
   */
  degradedResponseTime?: number
  /**
   * The response time in milliseconds (handshake plus steps) where the check
   * fails.
   *
   * @defaultValue 20000
   * @minimum 0
   * @maximum 60000
   */
  maxResponseTime?: number
}

/**
 * Creates an MCP Check to monitor a remote MCP server (Streamable HTTP).
 *
 * Every run connects, negotiates the protocol version, fetches the tool
 * catalogue and runs the steps in order in one session, with assertions on
 * every step. A tool call fails the step on a JSON-RPC error or a result
 * with `isError: true`; a content assertion catches a failure in prose.
 *
 * @example
 * ```typescript
 * new McpCheck('docs-mcp', {
 *   name: 'Docs MCP: search',
 *   request: {
 *     url: 'https://mcp.example.com/mcp',
 *     headers: [{ key: 'Authorization', value: 'Bearer {{MCP_TOKEN}}' }],
 *     mcpConfig: {
 *       steps: [
 *         {
 *           key: 'catalogue',
 *           operation: 'LIST_TOOLS',
 *           assertions: [McpAssertionBuilder.toolList('$.names').contains('search')],
 *         },
 *         {
 *           key: 'search',
 *           operation: 'CALL_TOOL',
 *           toolName: 'search',
 *           arguments: { query: 'checkly' },
 *           assertions: [McpAssertionBuilder.resultText().contains('results')],
 *         },
 *       ],
 *     },
 *   },
 * })
 * ```
 *
 * @see {@link https://www.checklyhq.com/docs/constructs/mcp-check/ | McpCheck API Reference}
 */
export class McpCheck extends RuntimeCheck {
  readonly request: McpRequest
  readonly setupScript?: Content | Entrypoint
  readonly tearDownScript?: Content | Entrypoint
  readonly degradedResponseTime?: number
  readonly maxResponseTime?: number

  /**
   * Constructs the MCP Check instance
   *
   * @param logicalId unique project-scoped resource name identification
   * @param props check configuration properties
   */
  constructor (logicalId: string, props: McpCheckProps) {
    super(logicalId, props)

    this.request = props.request
    this.setupScript = props.setupScript
    this.tearDownScript = props.tearDownScript
    this.degradedResponseTime = props.degradedResponseTime
    this.maxResponseTime = props.maxResponseTime

    Session.registerConstruct(this)
    this.addSubscriptions()
    this.addPrivateLocationCheckAssignments()
  }

  describe (): string {
    return `McpCheck:${this.logicalId}`
  }

  async validate (diagnostics: Diagnostics): Promise<void> {
    await super.validate(diagnostics)

    await this.validateScript(diagnostics, 'setupScript', this.setupScript)
    await this.validateScript(diagnostics, 'tearDownScript', this.tearDownScript)

    if (this.runtimeId && !Session.getRuntime(this.runtimeId)) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        'runtimeId',
        new Error(`"${this.runtimeId}" is not a known runtime.`),
      ))
    }

    await validateResponseTimes(diagnostics, this, {
      degradedResponseTime: MAX_RESPONSE_TIME_LIMIT,
      maxResponseTime: MAX_RESPONSE_TIME_LIMIT,
      defaultDegradedResponseTime: DEFAULT_DEGRADED_RESPONSE_TIME,
      defaultMaxResponseTime: DEFAULT_MAX_RESPONSE_TIME,
    })

    if (this.privateLocations?.length) {
      diagnostics.add(new UnsupportedPropertyDiagnostic(
        'privateLocations',
        new Error('MCP checks cannot run on private locations yet.'),
      ))
    }

    this.validateKeyValues(diagnostics, 'request.headers', this.request.headers ?? [])
    this.validateKeyValues(diagnostics, 'request.queryParameters', this.request.queryParameters ?? [])
    this.validateConfig(diagnostics, this.request.mcpConfig)
  }

  private async validateScript (
    diagnostics: Diagnostics,
    property: 'setupScript' | 'tearDownScript',
    script: Content | Entrypoint | undefined,
  ): Promise<void> {
    if (!script) {
      return
    }
    if (!isEntrypoint(script) && !isContent(script)) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        property,
        new Error(`Either "entrypoint" or "content" is required.`),
      ))
    } else if (isEntrypoint(script) && isContent(script)) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        property,
        new Error(`Provide exactly one of "entrypoint" or "content", but not both.`),
      ))
    } else if (isEntrypoint(script)) {
      const entrypoint = this.resolveContentFilePath(script.entrypoint)
      try {
        await fs.access(entrypoint, fs.constants.R_OK)
      } catch (err: any) {
        diagnostics.add(new InvalidPropertyValueDiagnostic(
          property,
          new Error(`Unable to access entrypoint file "${entrypoint}": ${err.message}`, { cause: err }),
        ))
      }
    }
  }

  private validateKeyValues (diagnostics: Diagnostics, path: string, items: McpKeyValue[]): void {
    for (const [index, item] of items.entries()) {
      if (item.redacted === true && item.locked !== true) {
        diagnostics.add(new InvalidPropertyValueDiagnostic(
          `${path}[${index}].redacted`,
          new Error('Only a locked value can be redacted. Set "locked: true", or remove "redacted".'),
        ))
      } else if (item.redacted === true && item.value !== null) {
        diagnostics.add(new InvalidPropertyValueDiagnostic(
          `${path}[${index}].value`,
          new Error('A redacted item keeps the value stored in Checkly. Set "value: null", or remove "redacted".'),
        ))
      } else if (item.value === null && item.redacted !== true) {
        diagnostics.add(new InvalidPropertyValueDiagnostic(
          `${path}[${index}].value`,
          new Error('A value is required. Only a locked, redacted item keeps the value stored in Checkly.'),
        ))
      }
    }
  }

  private validateConfig (diagnostics: Diagnostics, config: McpConfig): void {
    const steps = config.steps ?? []
    const callsATool = steps.some(step => step.operation === 'CALL_TOOL')
    const credentialed = this.isCredentialed()

    const timeout = config.stepTimeoutSeconds
    if (timeout !== undefined && !(Number.isInteger(timeout) && timeout >= 1 && timeout <= 30)) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        'request.mcpConfig.stepTimeoutSeconds',
        new Error(`The step timeout must be a whole number of seconds from 1 to 30. The current value is ${timeout}.`),
      ))
    }

    if (config.oauth != null && !config.oauth.connection) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        'request.mcpConfig.oauth.connection',
        new Error('Name the connection, e.g. oauth: { connection: \'linear-prod\' }. '
          + 'Create one with `npx checkly mcp login <url> --name <name>`.'),
      ))
    }

    if (config.oauth != null
      && (this.request.headers ?? []).some(header => header.key.toLowerCase() === 'authorization')) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        'request.headers',
        new Error('A check that uses an OAuth connection cannot also set an Authorization header: '
          + 'Checkly adds it from the connection.'),
      ))
    }

    if (credentialed && !callsATool) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        'request.mcpConfig.steps',
        new Error('A check with credentials must call at least one tool: many servers list their tools even '
          + 'for an invalid credential, so a list-only check cannot tell that the credential stopped working. '
          + 'Credentials are an OAuth connection, a setup script, any query parameter, or any header other '
          + 'than Accept, Accept-Language, User-Agent and Cache-Control.'),
      ))
    }

    if (config.authEnforcement === true && !(credentialed && callsATool)) {
      diagnostics.add(new InvalidPropertyValueDiagnostic(
        'request.mcpConfig.authEnforcement',
        new Error('An auth enforcement check needs a credential and at least one tool call.'),
      ))
    }

    this.validateSteps(diagnostics, steps)
  }

  private validateSteps (diagnostics: Diagnostics, steps: McpStep[]): void {
    const invalid = (path: string, message: string) =>
      diagnostics.add(new InvalidPropertyValueDiagnostic(path, new Error(message)))

    if (steps.length < MIN_STEPS || steps.length > MAX_STEPS) {
      invalid('request.mcpConfig.steps', `A check has ${MIN_STEPS} to ${MAX_STEPS} steps; this one has ${steps.length}.`)
    }

    const keys = new Set<string>()
    // A variable a step extracts is defined from the next step on. A
    // {{NAME}} that no earlier step extracts may still be an environment
    // variable, so only a use before its own extraction is an error.
    const extractedAt = new Map<string, number>()
    for (const [index, step] of steps.entries()) {
      for (const { variable } of step.extract ?? []) {
        if (!extractedAt.has(variable)) {
          extractedAt.set(variable, index)
        }
      }
    }

    for (const [index, step] of steps.entries()) {
      const path = `request.mcpConfig.steps[${index}]`

      if (!STEP_KEY_PATTERN.test(step.key)) {
        invalid(`${path}.key`, `The step key "${step.key}" must match ${STEP_KEY_PATTERN}.`)
      }
      if (keys.has(step.key)) {
        invalid(`${path}.key`, `The step key "${step.key}" is used twice. Keys identify steps across deploys.`)
      }
      keys.add(step.key)

      if (step.operation === 'CALL_TOOL' && !step.toolName) {
        invalid(`${path}.toolName`, `The step "${step.key}" calls a tool but names none.`)
      }

      const allowed = STEP_ASSERTION_SOURCES[step.operation]
      for (const [assertionIndex, assertion] of (step.assertions ?? []).entries()) {
        if (allowed && !allowed.has(assertion.source)) {
          invalid(
            `${path}.assertions[${assertionIndex}].source`,
            `A ${step.operation} step cannot assert on ${assertion.source}; use one of ${[...allowed].join(', ')}.`,
          )
        }
      }

      for (const [extractIndex, { variable }] of (step.extract ?? []).entries()) {
        if (!EXTRACT_VARIABLE_PATTERN.test(variable)) {
          invalid(`${path}.extract[${extractIndex}].variable`,
            `The variable "${variable}" must match ${EXTRACT_VARIABLE_PATTERN}.`)
        }
      }

      for (const variable of templateVariables(step.arguments)) {
        const definedAt = extractedAt.get(variable)
        if (definedAt !== undefined && definedAt >= index) {
          invalid(`${path}.arguments`,
            `The step "${step.key}" uses {{${variable}}} before the step that extracts it.`)
        }
      }

      if (step.operation === 'CALL_TOOL'
        && !(step.assertions ?? []).some(assertion => MCP_CONTENT_ASSERTION_SOURCES.has(assertion.source))) {
        diagnostics.add(new WarningDiagnostic({
          title: 'Tool call without a content assertion',
          message:
            `The step "${step.key}" (${path}) has no assertion on what the tool returns. Servers often report a `
            + `failure in prose ("Repository not found") with isError false, which this step will not catch.`
            + `\n\n`
            + `Hint: Add e.g. McpAssertionBuilder.resultText().contains('...') or `
            + `McpAssertionBuilder.structuredContent('$.items').notEmpty().`,
        }))
      }
    }
  }

  /**
   * Whether the check's own configuration carries a credential: an OAuth
   * connection, a setup script, any query parameter or any header outside the
   * allowlist. The API decides on the configuration merged with the group.
   */
  private isCredentialed (): boolean {
    return this.request.mcpConfig.oauth != null
      || this.setupScript !== undefined
      || (this.request.queryParameters ?? []).some(param => Boolean(param.key))
      || (this.request.headers ?? []).some(header =>
        Boolean(header.key) && !NON_CREDENTIAL_HEADERS.has(header.key.toLowerCase()))
  }

  async bundle (bundler: Bundler): Promise<McpCheckBundle> {
    const props: McpCheckBundleProps = {}

    if (this.setupScript) {
      if (isEntrypoint(this.setupScript)) {
        const { script, scriptPath, dependencies } = await ApiCheck.bundle(
          bundler,
          this.resolveContentFilePath(this.setupScript.entrypoint),
          this.runtimeId,
        )
        props.localSetupScript = script
        props.setupScriptPath = scriptPath
        props.setupScriptDependencies = dependencies
      } else {
        props.localSetupScript = this.setupScript.content
      }
    }

    if (this.tearDownScript) {
      if (isEntrypoint(this.tearDownScript)) {
        const { script, scriptPath, dependencies } = await ApiCheck.bundle(
          bundler,
          this.resolveContentFilePath(this.tearDownScript.entrypoint),
          this.runtimeId,
        )
        props.localTearDownScript = script
        props.tearDownScriptPath = scriptPath
        props.tearDownScriptDependencies = dependencies
      } else {
        props.localTearDownScript = this.tearDownScript.content
      }
    }

    return new McpCheckBundle(this, props)
  }

  synthesize () {
    return {
      ...super.synthesize(),
      checkType: 'MCP',
      request: synthesizeRequest(this.request),
      degradedResponseTime: this.degradedResponseTime ?? DEFAULT_DEGRADED_RESPONSE_TIME,
      maxResponseTime: this.maxResponseTime ?? DEFAULT_MAX_RESPONSE_TIME,
    }
  }
}

/**
 * The request as the API takes it (TECH_DESIGN §3.1), with every default
 * written out, in the order of the public contract.
 */
function synthesizeRequest (request: McpRequest) {
  const config = request.mcpConfig
  return {
    url: request.url,
    headers: (request.headers ?? []).map(synthesizeKeyValue),
    queryParameters: (request.queryParameters ?? []).map(synthesizeKeyValue),
    assertions: (request.assertions ?? []).map(synthesizeAssertion),
    mcpConfig: {
      protocolVersion: config.protocolVersion ?? 'LATEST',
      downgradePolicy: config.downgradePolicy ?? 'FAIL',
      oauth: config.oauth ? { connection: config.oauth.connection } : null,
      authEnforcement: config.authEnforcement ?? false,
      drift: { mode: config.drift?.mode ?? 'WARN' },
      stepTimeoutSeconds: config.stepTimeoutSeconds ?? DEFAULT_STEP_TIMEOUT_SECONDS,
      steps: (config.steps ?? []).map(step => ({
        key: step.key,
        name: step.name ?? '',
        operation: step.operation,
        toolName: step.toolName ?? null,
        arguments: step.arguments ?? {},
        assertions: (step.assertions ?? []).map(synthesizeAssertion),
        extract: (step.extract ?? []).map(extract => ({
          variable: extract.variable,
          source: extract.source,
          property: extract.property ?? null,
          regex: extract.regex ?? null,
        })),
        allowSideEffects: step.allowSideEffects ?? false,
      })),
    },
  }
}

/** `redacted` is written only when set: it asks the API to keep the stored value, it is not a property of the item. */
function synthesizeKeyValue (item: McpKeyValue) {
  return {
    key: item.key,
    value: item.value,
    locked: item.locked ?? false,
    ...(item.redacted === true ? { redacted: true } : {}),
  }
}

function synthesizeAssertion (assertion: McpStepAssertion | McpCheckAssertion) {
  return {
    source: assertion.source,
    comparison: assertion.comparison,
    property: assertion.property ?? '',
    target: assertion.target ?? '',
    regex: assertion.regex ?? null,
  }
}

/** The {{NAME}} references in the string leaves of a JSON value. */
function templateVariables (value: unknown): string[] {
  if (typeof value === 'string') {
    return [...value.matchAll(TEMPLATE_VARIABLE)].map(match => match[1])
  }
  if (Array.isArray(value)) {
    return value.flatMap(templateVariables)
  }
  if (value && typeof value === 'object') {
    return Object.values(value).flatMap(templateVariables)
  }
  return []
}
