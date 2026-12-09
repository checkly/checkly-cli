import { Codegen, Context } from './internal/codegen/index.js'
import { expr, GeneratedFile, ident, ObjectValueBuilder, unknown, Value } from '../sourcegen/index.js'
import { valueForStatusPageServiceReference } from './status-page-service-codegen.js'
import { valueForStatusPageV3Ref } from './status-page-v3-codegen.js'
import { valueForStatusPageV3ComponentRef } from './status-page-v3-component-codegen.js'
import { reminderFromMinutes } from './internal/maintenance-window-reminders.js'

/** The expression for a timestamp the API reports as an ISO string: `new Date('<iso>')`. */
export function valueForDate (iso: string): Value {
  return expr(ident('Date'), builder => {
    builder.new(builder => {
      builder.string(iso)
    })
  })
}

export interface MaintenanceWindowComponentImpactResource {
  componentId: string
  status?: string | null
}

export interface MaintenanceWindowComponentConfigResource {
  statusPageId: string
  affectAllComponents?: boolean | null
  components?: MaintenanceWindowComponentImpactResource[] | null
}

/** The import format of `statusPageVisibility`: physical ids where the construct takes references. */
export interface MaintenanceWindowStatusPageVisibilityResource {
  enabled?: boolean | null
  severity?: string | null
  affectAllServices?: boolean | null
  notifyOnStart?: boolean | null
  notifyOnEnd?: boolean | null
  suppressAutoIncidents?: boolean | null
  reminderMinutesBefore?: number[] | null
  autoStart?: boolean | null
  autoEnd?: boolean | null
  showAffectedServices?: boolean | null
  statusPageIds?: string[] | null
  serviceIds?: string[] | null
  componentConfigs?: MaintenanceWindowComponentConfigResource[] | null
}

export interface MaintenanceWindowResource {
  name: string
  description?: string | null
  tags: Array<string>
  startsAt: string
  endsAt: string
  repeatInterval?: number | null
  repeatUnit?: string
  repeatCron?: string | null
  repeatEndsAt?: string
  timezone?: string | null
  pauseAllChecks?: boolean
  silenceAlertsTags?: Array<string>
  silenceAllAlerts?: boolean
  statusPageVisibility?: MaintenanceWindowStatusPageVisibilityResource | null
  /**
   * The version (2 or 3) of every status page the window links, by page ID,
   * which picks `StatusPage.fromId()` or `StatusPageV3.fromId()` for a page
   * referenced by ID. Only an import plan carries it; without it, the
   * versions registered on the codegen context decide, and a page known to
   * neither is referenced as a v3 page.
   */
  statusPageVersions?: Record<string, number> | null
}

const VISIBILITY = 'statusPageVisibility'

// The flags in the order the construct documents them, with the value an
// omitted one means.
const VISIBILITY_FLAGS = [
  ['enabled', false],
  ['affectAllServices', false],
  ['notifyOnStart', false],
  ['notifyOnEnd', false],
  ['suppressAutoIncidents', false],
  ['autoStart', true],
  ['autoEnd', true],
  ['showAffectedServices', true],
] as const satisfies ReadonlyArray<readonly [keyof MaintenanceWindowStatusPageVisibilityResource, boolean]>

const DEFAULT_COMPONENT_STATUS = 'UNDER_MAINTENANCE'

/**
 * The visibility with what an omitted property means filled in and the
 * service list cleared when every service is affected (the account then
 * lists each service of the linked pages, which the code does not name).
 */
function normalizedVisibility (visibility: MaintenanceWindowStatusPageVisibilityResource) {
  const affectAllServices = visibility.affectAllServices ?? false
  return {
    severity: visibility.severity ?? null,
    reminderMinutesBefore: visibility.reminderMinutesBefore ?? [],
    statusPageIds: visibility.statusPageIds ?? [],
    serviceIds: affectAllServices ? [] : visibility.serviceIds ?? [],
    componentConfigs: visibility.componentConfigs ?? [],
  }
}

/**
 * A page linked in `statusPages`, of either generation: a v2 page (by
 * `versions`, or else by the version registered on the context) through
 * `StatusPage`, any other through `StatusPageV3`.
 */
function valueForLinkedStatusPage (
  file: GeneratedFile,
  statusPageId: string,
  versions: Record<string, number> | null | undefined,
  context: Context,
): Value {
  const version = versions?.[statusPageId] ?? context.statusPageVersion(statusPageId)
  return valueForStatusPageV3Ref(file, statusPageId, context, version === 2 ? 'StatusPage' : 'StatusPageV3')
}

/**
 * Refuses a window linked to status pages without affecting anything on
 * them: no services, no component configs and not every service. The
 * construct rejects such a link, so generating it would give code that
 * cannot be deployed.
 *
 * @throws Error saying what is missing.
 */
function refuseUnaffectedStatusPages (visibility: MaintenanceWindowStatusPageVisibilityResource): void {
  const normalized = normalizedVisibility(visibility)
  if (normalized.statusPageIds.length > 0 && normalized.serviceIds.length === 0
    && visibility.affectAllServices !== true && normalized.componentConfigs.length === 0) {
    throw new Error(
      `The maintenance window is linked to the status pages ${normalized.statusPageIds.join(', ')} without `
      + `affecting any of their services or components. Select the affected services or components, or unlink the `
      + `pages, in the Checkly app, and import again.`,
    )
  }
}

/**
 * Builds `statusPageVisibility`, leaving out every property at its default
 * and the whole object when nothing differs from the defaults (unless the
 * code being rendered spells it out).
 */
function buildStatusPageVisibility (
  builder: ObjectValueBuilder,
  visibility: MaintenanceWindowStatusPageVisibilityResource,
  statusPageVersions: Record<string, number> | null | undefined,
  file: GeneratedFile,
  context: Context,
): void {
  const normalized = normalizedVisibility(visibility)
  // A spelled-out path may name a list by its import-format key or by the
  // construct's (`statusPageIds` or `statusPages`); either counts.
  const spelled = (...keys: string[]) => keys.some(key => context.spelledOut(`${VISIBILITY}.${key}`))

  // The flags to write, by key: those off their default or spelled out.
  const flags = new Map<string, boolean>()
  for (const [key, fallback] of VISIBILITY_FLAGS) {
    const value = visibility[key] ?? fallback
    if (value !== fallback || spelled(key)) {
      flags.set(key, value)
    }
  }
  const severity = normalized.severity !== null
  const reminders = normalized.reminderMinutesBefore.length > 0 || spelled('reminderMinutesBefore', 'notifyBefore')
  const pages = normalized.statusPageIds.length > 0 || spelled('statusPageIds', 'statusPages')
  const services = normalized.serviceIds.length > 0 || spelled('serviceIds', 'services')
  const configs = normalized.componentConfigs.length > 0 || spelled('componentConfigs')

  if (flags.size === 0 && !severity && !reminders && !pages && !services && !configs
    && !context.spelledOut(VISIBILITY)) {
    return
  }

  builder.object(VISIBILITY, builder => {
    const flag = (key: string) => {
      const value = flags.get(key)
      if (value !== undefined) {
        builder.boolean(key, value)
      }
    }

    flag('enabled')
    if (normalized.severity !== null) {
      builder.string('severity', normalized.severity)
    }
    flag('affectAllServices')
    flag('notifyOnStart')
    flag('notifyOnEnd')
    flag('suppressAutoIncidents')
    if (reminders) {
      builder.value('notifyBefore', unknown(normalized.reminderMinutesBefore.map(reminderFromMinutes)))
    }
    flag('autoStart')
    flag('autoEnd')
    flag('showAffectedServices')

    if (pages) {
      builder.array('statusPages', builder => {
        for (const statusPageId of normalized.statusPageIds) {
          builder.value(valueForLinkedStatusPage(file, statusPageId, statusPageVersions, context))
        }
      })
    }

    if (services) {
      builder.array('services', builder => {
        for (const serviceId of normalized.serviceIds) {
          builder.value(valueForStatusPageServiceReference(file, serviceId, context))
        }
      })
    }

    if (configs) {
      builder.array('componentConfigs', builder => {
        for (const config of normalized.componentConfigs) {
          builder.object(builder => {
            builder.value('statusPage', valueForStatusPageV3Ref(file, config.statusPageId, context))
            if (config.affectAllComponents) {
              builder.boolean('affectAllComponents', true)
            }
            const components = config.components ?? []
            if (components.length > 0) {
              builder.array('components', builder => {
                for (const { componentId, status } of components) {
                  builder.object(builder => {
                    builder.value('component', valueForStatusPageV3ComponentRef(file, componentId, context))
                    if (status && status !== DEFAULT_COMPONENT_STATUS) {
                      builder.string('status', status)
                    }
                  })
                }
              })
            }
          })
        }
      })
    }
  })
}

const construct = 'MaintenanceWindow'

export class MaintenanceWindowCodegen extends Codegen<MaintenanceWindowResource> {
  describe (resource: MaintenanceWindowResource): string {
    return `Maintenance Window: ${resource.name}`
  }

  gencode (logicalId: string, resource: MaintenanceWindowResource, context: Context): void {
    if (resource.statusPageVisibility) {
      refuseUnaffectedStatusPages(resource.statusPageVisibility)
    }

    const filePath = context.filePath('resources/maintenance-windows', resource.name, {
      unique: true,
    })

    const file = this.program.generatedConstructFile(filePath.fullPath)

    file.namedImport(construct, 'checkly/constructs')

    file.section(expr(ident(construct), builder => {
      builder.new(builder => {
        builder.string(logicalId)
        builder.object(builder => {
          builder.string('name', resource.name)

          if (resource.description) {
            builder.string('description', resource.description)
          }

          if (resource.tags?.length) {
            builder.array('tags', builder => {
              for (const tag of resource.tags) {
                builder.string(tag)
              }
            })
          }

          builder.value('startsAt', valueForDate(resource.startsAt))
          builder.value('endsAt', valueForDate(resource.endsAt))

          if (resource.repeatInterval !== undefined && resource.repeatInterval !== null) {
            builder.number('repeatInterval', resource.repeatInterval)
          }

          if (resource.repeatUnit) {
            builder.string('repeatUnit', resource.repeatUnit)
          }

          if (resource.repeatCron) {
            builder.string('repeatCron', resource.repeatCron)
          }

          if (resource.repeatEndsAt) {
            builder.value('repeatEndsAt', valueForDate(resource.repeatEndsAt))
          }

          // UTC is what an omitted timezone means, so it is left out like the other defaults.
          if (resource.timezone && resource.timezone !== 'UTC') {
            builder.string('timezone', resource.timezone)
          }

          // The default value for pauseAllChecks is false, only include if true.
          if (resource.pauseAllChecks !== undefined && resource.pauseAllChecks) {
            builder.boolean('pauseAllChecks', resource.pauseAllChecks)
          }

          if (resource.silenceAlertsTags?.length) {
            const silenceAlertsTags = resource.silenceAlertsTags
            builder.array('silenceAlertsTags', builder => {
              for (const tag of silenceAlertsTags) {
                builder.string(tag)
              }
            })
          }

          // The default value for silenceAllAlerts is false, only include if true.
          if (resource.silenceAllAlerts !== undefined && resource.silenceAllAlerts) {
            builder.boolean('silenceAllAlerts', resource.silenceAllAlerts)
          }

          if (resource.statusPageVisibility) {
            const { statusPageVisibility, statusPageVersions } = resource
            buildStatusPageVisibility(builder, statusPageVisibility, statusPageVersions, file, context)
          }
        })
      })
    }))
  }
}
