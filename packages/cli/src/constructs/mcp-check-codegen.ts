import { Codegen, Context, validateScript } from './internal/codegen/index.js'
import { expr, GeneratedFile, ident, ObjectValueBuilder } from '../sourcegen/index.js'
import { buildRuntimeCheckProps, RuntimeCheckResource } from './check-codegen.js'
import { McpRequest } from './mcp-request.js'
import { valueForMcpRequest } from './mcp-request-codegen.js'

export interface McpCheckResource extends RuntimeCheckResource {
  checkType: 'MCP'
  request: McpRequest
  localSetupScript?: string | null
  setupSnippetId?: number | null
  localTearDownScript?: string | null
  tearDownSnippetId?: number | null
  degradedResponseTime?: number
  maxResponseTime?: number
}

const construct = 'McpCheck'

export class McpCheckCodegen extends Codegen<McpCheckResource> {
  describe (resource: McpCheckResource): string {
    return `MCP Check: ${resource.name}`
  }

  gencode (logicalId: string, resource: McpCheckResource, context: Context): void {
    const filePath = context.filePath('resources/mcp-checks', resource.name, {
      tags: resource.tags,
      isolate: true,
      unique: true,
    })

    const file = this.program.generatedConstructFile(filePath.fullPath)

    file.namedImport(construct, 'checkly/constructs')

    file.section(expr(ident(construct), builder => {
      builder.new(builder => {
        builder.string(logicalId)
        builder.object(builder => {
          this.buildScript(builder, file, context, 'setupScript', resource.localSetupScript, resource.setupSnippetId)
          this.buildScript(
            builder, file, context, 'tearDownScript', resource.localTearDownScript, resource.tearDownSnippetId,
          )

          if (resource.degradedResponseTime !== undefined) {
            builder.number('degradedResponseTime', resource.degradedResponseTime)
          }

          if (resource.maxResponseTime !== undefined) {
            builder.number('maxResponseTime', resource.maxResponseTime)
          }

          buildRuntimeCheckProps(this.program, file, builder, resource, context)

          builder.value('request', valueForMcpRequest(file, resource.request))
        })
      })
    }))
  }

  /** A setup or teardown script as its own file next to the construct, as for API checks. */
  private buildScript (
    builder: ObjectValueBuilder,
    file: GeneratedFile,
    context: Context,
    property: 'setupScript' | 'tearDownScript',
    content: string | null | undefined,
    snippetId: number | null | undefined,
  ): void {
    const basename = property === 'setupScript' ? 'setup-script' : 'teardown-script'

    if (content) {
      validateScript(content)

      for (const snippetFile of context.findScriptSnippetFiles(content)) {
        const aliasFile = this.program.generatedSupportFile(`${file.dirname}/snippets/${snippetFile.basename}`)
        aliasFile.plainImport(aliasFile.relativePath(snippetFile))
      }

      builder.object(property, builder => {
        const scriptFile = this.program.staticSupportFile(`${file.dirname}/${basename}`, content)
        builder.string('entrypoint', file.relativePath(scriptFile))
      })
    } else if (snippetId) {
      const snippetFile = context.lookupAuxiliarySnippetFile(snippetId)
      if (!snippetFile) {
        throw new Error(`The ${property} refers to snippet #${snippetId} which is missing`)
      }

      const scriptFile = this.program.generatedSupportFile(`${file.dirname}/${basename}`)
      scriptFile.plainImport(scriptFile.relativePath(snippetFile))

      builder.object(property, builder => {
        builder.string('entrypoint', file.relativePath(scriptFile))
      })
    }
  }
}
