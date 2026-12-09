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
  /** The version (2 or 3) of every status page the window links, by page ID. Only an import plan carries it. */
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
 * Whether every setting of a visibility is at its default and it links
 * nothing: the construct without `statusPageVisibility` means the same.
 */
export function isDefaultVisibility (visibility: MaintenanceWindowStatusPageVisibilityResource): boolean {
  const normalized = normalizedVisibility(visibility)
  return VISIBILITY_FLAGS.every(([key, fallback]) => (visibility[key] ?? fallback) === fallback)
    && normalized.severity === null && normalized.reminderMinutesBefore.length === 0
    && normalized.statusPageIds.length === 0 && normalized.serviceIds.length === 0
    && normalized.componentConfigs.length === 0
}

/**
 * What a window links and affects, in a form two visibilities that mean the
 * same compare equal in: omitted values at their defaults, the service list
 * cleared when every service is affected, and every list sorted.
 */
export function linkMeaning (visibility: MaintenanceWindowStatusPageVisibilityResource) {
  const normalized = normalizedVisibility(visibility)
  return {
    affectAllServices: visibility.affectAllServices ?? false,
    statusPages: normalized.statusPageIds.map(String).sort(),
    services: normalized.serviceIds.map(String).sort(),
    componentConfigs: normalized.componentConfigs.map(config => JSON.stringify([
      String(config.statusPageId),
      config.affectAllComponents ?? false,
      (config.components ?? [])
        .map(component => `${String(component.componentId)} ${component.status ?? DEFAULT_COMPONENT_STATUS}`).sort(),
    ])).sort(),
  }
}

/**
 * The first v2 status page a window is linked to, given the version of each
 * linked page: the construct has no `fromId()` for one, and
 * `StatusPageV3.fromId()` would name the wrong kind of page.
 */
export function v2StatusPageOf (statusPageVersions: Record<string, number>): string | undefined {
  return Object.entries(statusPageVersions).find(([, version]) => version === 2)?.[0]
}

/**
 * Refuses a window linked to a v2 status page (`v2StatusPageOf`). The
 * import plan reports the version of each linked page.
 *
 * @throws Error naming the page.
 */
function refuseV2StatusPages (statusPageVersions: Record<string, number>): void {
  const statusPageId = v2StatusPageOf(statusPageVersions)
  if (statusPageId !== undefined) {
    throw new Error(
      `The maintenance window is linked to the v2 status page ${statusPageId}, which a maintenance window `
      + `cannot reference yet. Migrate the page to a v3 status page, or unlink it from the window, and import again.`,
    )
  }
}

/**
 * Whether a window is linked to status pages without affecting anything on
 * them: no services, no component configs and not every service. The
 * construct rejects such a link, so code holding it cannot be deployed.
 */
export function affectsNothing (visibility: MaintenanceWindowStatusPageVisibilityResource): boolean {
  const normalized = normalizedVisibility(visibility)
  return normalized.statusPageIds.length > 0 && normalized.serviceIds.length === 0
    && visibility.affectAllServices !== true && normalized.componentConfigs.length === 0
}

/**
 * Refuses a window whose links affect nothing on their pages
 * (`affectsNothing`).
 *
 * @throws Error saying what is missing.
 */
function refuseUnaffectedStatusPages (visibility: MaintenanceWindowStatusPageVisibilityResource): void {
  if (affectsNothing(visibility)) {
    const normalized = normalizedVisibility(visibility)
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
export function buildStatusPageVisibility (
  builder: ObjectValueBuilder,
  visibility: MaintenanceWindowStatusPageVisibilityResource,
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
          builder.value(valueForStatusPageV3Ref(file, statusPageId, context))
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
    if (resource.statusPageVersions) {
      refuseV2StatusPages(resource.statusPageVersions)
    }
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
            buildStatusPageVisibility(builder, resource.statusPageVisibility, file, context)
          }
        })
      })
    }))
  }
}
