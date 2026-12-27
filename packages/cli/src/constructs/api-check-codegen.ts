import { Codegen, Context, validateScript } from './internal/codegen/index.js'
import { snippetAliasPath } from './internal/codegen/snippet.js'
import { expr, GeneratedFile, ident } from '../sourcegen/index.js'
import { buildRuntimeCheckProps, RuntimeCheckResource } from './check-codegen.js'
import { Request } from './api-request.js'
import { valueForRequest } from './api-request-codegen.js'

export interface ApiCheckResource extends RuntimeCheckResource {
  checkType: 'API'
  request: Request
  localSetupScript?: string
  setupScriptPath?: string
  setupSnippetId?: number | null
  localTearDownScript?: string
  tearDownScriptPath?: string
  tearDownSnippetId?: number | null
  degradedResponseTime?: number | null
  maxResponseTime?: number | null
}

const construct = 'ApiCheck'

export class ApiCheckCodegen extends Codegen<ApiCheckResource> {
  describe (resource: ApiCheckResource): string {
    return `API Check: ${resource.name}`
  }

  gencode (logicalId: string, resource: ApiCheckResource, context: Context): void {
    const filePath = context.filePath('resources/api-checks', resource.name, {
      tags: resource.tags,
      isolate: true,
      unique: true,
    })

    const file = this.program.generatedConstructFile(context.constructFilePath(filePath.fullPath))

    file.namedImport(construct, 'checkly/constructs')

    context.declareConstruct(file, () => expr(ident(construct), builder => {
      builder.new(builder => {
        builder.string(logicalId)
        builder.object(builder => {
          const setupScript = this.#script(file, context, {
            kind: 'setupScript',
            content: resource.localSetupScript,
            snippetId: resource.setupSnippetId,
            generatedName: 'setup-script',
            pointer: '/localSetupScript',
            missing: `Setup script refers to snippet #${resource.setupSnippetId} which is missing`,
          })
          if (setupScript !== undefined) {
            builder.object('setupScript', builder => {
              builder.string('entrypoint', setupScript)
            })
          }

          const tearDownScript = this.#script(file, context, {
            kind: 'tearDownScript',
            content: resource.localTearDownScript,
            snippetId: resource.tearDownSnippetId,
            generatedName: 'teardown-script',
            pointer: '/localTearDownScript',
            missing: `Teardown script refers to snippet #${resource.tearDownSnippetId} which is missing`,
          })
          if (tearDownScript !== undefined) {
            builder.object('tearDownScript', builder => {
              builder.string('entrypoint', tearDownScript)
            })
          }

          if (resource.degradedResponseTime != null) {
            builder.number('degradedResponseTime', resource.degradedResponseTime)
          }

          if (resource.maxResponseTime != null) {
            builder.number('maxResponseTime', resource.maxResponseTime)
          }

          buildRuntimeCheckProps(this.program, file, builder, resource, context, {
            includeShouldFail: true,
            includeRetryOnlyOn: true,
          })

          builder.value('request', valueForRequest(this.program, file, context, resource.request))
        })
      })
    }))
  }

  /**
   * Writes a setup or teardown script to a file of its own and returns its
   * entrypoint relative to `file`, the construct's; undefined for a check
   * without one. A script of its own goes to its stored path (see
   * `Context.supportFilePath`), with the `./snippets/` folder it requires
   * from next to it; a script taken from a snippet is a file importing it.
   */
  #script (file: GeneratedFile, context: Context, script: {
    kind: 'setupScript' | 'tearDownScript'
    content: string | undefined
    snippetId: number | null | undefined
    generatedName: string
    pointer: string
    missing: string
  }): string | undefined {
    const generated = () => `${file.dirname}/${script.generatedName}`

    if (script.content) {
      const content = script.content
      validateScript(content)

      const scriptPath = context.supportFilePath(script.kind, generated, { content })

      const snippetFiles = context.findScriptSnippetFiles(content)
      for (const snippetFile of snippetFiles) {
        const aliasPath = snippetAliasPath(scriptPath, snippetFile)
        if (aliasPath !== undefined) {
          const aliasFile = this.program.generatedSupportFile(aliasPath)
          aliasFile.plainImport(aliasFile.relativePath(snippetFile))
        }
      }

      const scriptFile = this.program.staticSupportFile(scriptPath, content)
      context.registerPropertyFile(scriptFile.path, script.pointer)
      return file.relativePath(scriptFile)
    }

    if (script.snippetId) {
      const snippetFile = context.lookupAuxiliarySnippetFile(script.snippetId)
      if (!snippetFile) {
        throw new Error(script.missing)
      }

      const scriptPath = context.supportFilePath(script.kind, generated, { stored: false })
      const scriptFile = this.program.generatedSupportFile(scriptPath)
      scriptFile.plainImport(scriptFile.relativePath(snippetFile))
      return file.relativePath(scriptFile)
    }

    return undefined
  }
}
