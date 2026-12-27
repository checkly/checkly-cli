import { Codegen, Context, namedReference } from './internal/codegen/index.js'
import { decl, expr, GeneratedFile, ident, Value } from '../sourcegen/index.js'

export interface StatusPageServiceResource {
  id: string
  name: string
}

const construct = 'StatusPageService'

/**
 * A `fromId()` reference, with the resource's name as a trailing comment
 * when it is known (see `namedReference`).
 */
export function valueForStatusPageServiceFromId (genfile: GeneratedFile, physicalId: string, name?: string): Value {
  genfile.namedImport(construct, 'checkly/constructs')

  return namedReference(expr(ident(construct), builder => {
    builder.member(ident('fromId'))
    builder.call(builder => {
      builder.string(physicalId)
    })
  }), name)
}

/**
 * A status page service as the generated code refers to it: the variable of
 * one generated in the same run, else the export of one the project already
 * declares, else a `fromId()` reference.
 */
export function valueForStatusPageServiceReference (
  genfile: GeneratedFile,
  physicalId: string,
  context: Context,
): Value {
  try {
    const serviceVariable = context.lookupStatusPageService(physicalId)
    return context.importVariable(serviceVariable, genfile)
  } catch {
    try {
      const serviceVariable = context.lookupFriendStatusPageService(physicalId)
      return context.importFriendVariable(serviceVariable, genfile)
    } catch {
      return valueForStatusPageServiceFromId(
        genfile,
        physicalId,
        context.referencedName('status-page-service', physicalId),
      )
    }
  }
}

export class StatusPageServiceCodegen extends Codegen<StatusPageServiceResource> {
  describe (resource: StatusPageServiceResource): string {
    return `Status Page Service: ${resource.name}`
  }

  prepare (logicalId: string, resource: StatusPageServiceResource, context: Context): void {
    const filePath = context.filePath('resources/status-pages/services', resource.name, {
      unique: true,
    })

    context.registerStatusPageService(
      resource.id,
      resource.name,
      this.program.generatedConstructFile(context.constructFilePath(filePath.fullPath)),
    )
  }

  gencode (logicalId: string, resource: StatusPageServiceResource, context: Context): void {
    const { id, file } = context.lookupStatusPageService(resource.id)

    file.namedImport(construct, 'checkly/constructs')

    file.section(decl(id, builder => {
      builder.variable(expr(ident(construct), builder => {
        builder.new(builder => {
          builder.string(logicalId)
          builder.object(builder => {
            builder.string('name', resource.name)
          })
        })
      }))

      context.exportConstruct(builder, id)
    }))
  }
}
