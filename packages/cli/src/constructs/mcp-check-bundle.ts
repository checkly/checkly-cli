import { McpCheck } from './mcp-check.js'
import { Bundle } from './construct.js'
import { SharedFileRef } from './session.js'

export interface McpCheckBundleProps {
  localSetupScript?: string
  setupScriptPath?: string
  setupScriptDependencies?: SharedFileRef[]
  localTearDownScript?: string
  tearDownScriptPath?: string
  tearDownScriptDependencies?: SharedFileRef[]
}

export class McpCheckBundle implements Bundle {
  mcpCheck: McpCheck
  props: McpCheckBundleProps

  constructor (mcpCheck: McpCheck, props: McpCheckBundleProps) {
    this.mcpCheck = mcpCheck
    this.props = props
  }

  synthesize () {
    // The scripts are sent as null when the code sets none, so that a deploy
    // removes a script set in Checkly instead of keeping it.
    return {
      ...this.mcpCheck.synthesize(),
      localSetupScript: this.props.localSetupScript ?? null,
      setupScriptPath: this.props.setupScriptPath ?? null,
      setupScriptDependencies: this.props.setupScriptDependencies ?? null,
      localTearDownScript: this.props.localTearDownScript ?? null,
      tearDownScriptPath: this.props.tearDownScriptPath ?? null,
      tearDownScriptDependencies: this.props.tearDownScriptDependencies ?? null,
    }
  }
}
