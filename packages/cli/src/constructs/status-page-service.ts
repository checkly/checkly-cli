import { Construct } from './construct.js'
import { Diagnostics } from './diagnostics.js'
import { validatePhysicalIdIsUuid } from './internal/common-diagnostics.js'
import { Session } from './session.js'
import {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  type StatusPageV3, // Used for @links in comments.
} from './status-page-v3.js'
import {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  type StatusPageV3Component, // Used for @links in comments.
} from './status-page-v3-component.js'

export interface StatusPageServiceProps {
  /**
   * The name of the service.
   */
  name: string
}

/**
 * Creates a reference to an existing Status Page Service.
 *
 * References link existing resources to a project without managing them.
 *
 * Use {@link StatusPageService.fromId()} instead of instantiating this class directly.
 */
export class StatusPageServiceRef extends Construct {
  constructor (logicalId: string, physicalId: string) {
    super(StatusPageService.__checklyType, logicalId, physicalId, false)
    Session.registerConstruct(this)
  }

  describe (): string {
    return `StatusPageServiceRef:${this.logicalId}`
  }

  async validate (diagnostics: Diagnostics): Promise<void> {
    await super.validate(diagnostics)
    await validatePhysicalIdIsUuid(diagnostics, 'StatusPageService', this.physicalId)
  }

  synthesize () {
    return null
  }
}

/**
 * Creates a Service for Status Pages.
 *
 * We strongly recommend upgrading to {@link StatusPageV3} and using {@link StatusPageV3Component}.
 *
 * The original Status Page works with cards and services and per-check
 * incident automations. The new, v3 Status Page works with components, a simpler
 * impact based system and automations directly controllable from a status page.
 *
 * @deprecated Use {@link StatusPageV3Component} instead.
 */
export class StatusPageService extends Construct {
  name: string

  static readonly __checklyType = 'status-page-service'

  /**
   * Constructs the Status Page Service instance
   *
   * @param logicalId unique project-scoped resource name identification
   * @param props status page service configuration properties
   *
   * {@link https://www.checklyhq.com/docs/constructs/status-page-service/ Read more in the docs}
   */
  constructor (logicalId: string, props: StatusPageServiceProps) {
    super(StatusPageService.__checklyType, logicalId)
    this.recordProps(props)
    this.name = props.name

    Session.registerConstruct(this)
  }

  describe (): string {
    return `StatusPageService:${this.logicalId}`
  }

  /**
   * @param id - The UUID of the existing status page service
   */
  static fromId (id: string) {
    return new StatusPageServiceRef(`status-page-service-${id}`, id)
  }

  synthesize (): any | null {
    return {
      name: this.name,
    }
  }
}
