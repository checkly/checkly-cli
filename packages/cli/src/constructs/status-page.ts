import { Construct } from './construct.js'
import { Session } from './session.js'
import { StatusPageService, StatusPageServiceRef } from './status-page-service.js'
import { Ref } from './ref.js'
import { Diagnostics } from './diagnostics.js'
import { DeprecatedConstructDiagnostic, InvalidPropertyValueDiagnostic } from './construct-diagnostics.js'
import { validatePhysicalIdIsUuid } from './internal/common-diagnostics.js'
import { validateStatusPageServices } from './internal/construct-lists.js'
import {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  type StatusPageV3, // Used for @links in comments.
} from './status-page-v3.js'

export interface StatusPageCardProps {
  /**
   * The name of the card.
   */
  name: string
  /**
   * A list of services to include in the card: ones the project declares, or
   * existing ones referenced with {@link StatusPageService.fromId()}.
   */
  services?: Array<StatusPageService | StatusPageServiceRef>
}

export type StatusPageTheme = 'AUTO' | 'DARK' | 'LIGHT'

export interface StatusPageProps {
  /**
   * The name of the status page.
   */
  name: string
  /**
   * The URL of the status page.
   */
  url: string
  /**
   * A list of cards to add to your status page.
   */
  cards: StatusPageCardProps[]
  /**
   * A custom user domain, e.g. "status.example.com". See the docs on updating your DNS and SSL usage.
   */
  customDomain?: string
  /**
   * A URL pointing to an image file that serves as the logo for the status page.
   */
  logo?: string
  /**
   * A URL pointing to an image file that serves as the logo in dark mode.
   */
  logoDark?: string
  /**
   * The URL that clicking the logo should redirect the user to.
   */
  redirectTo?: string
  /**
   * A URL pointing to an image file to be used as the favicon for the status page.
   */
  favicon?: string
  /**
   * The default theme of the status page.
   */
  defaultTheme?: StatusPageTheme
}

const deprecationHint = 'Please update to StatusPageV3, which is simpler to use and offers more features.'

/**
 * Creates a reference to an existing v2 Status Page, so a maintenance
 * window declared in code can be shown on it.
 *
 * Use {@link StatusPage.fromId()} instead of instantiating this class directly.
 *
 * @deprecated Use {@link StatusPageV3} pages instead.
 */
export class StatusPageRef extends Construct {
  constructor (logicalId: string, physicalId: string) {
    super(StatusPage.__checklyType, logicalId, physicalId, false)
    Session.registerConstruct(this)
  }

  describe (): string {
    return `StatusPageRef:${this.logicalId}`
  }

  async validate (diagnostics: Diagnostics): Promise<void> {
    await super.validate(diagnostics)
    await validatePhysicalIdIsUuid(diagnostics, 'StatusPage', this.physicalId)
    diagnostics.add(new DeprecatedConstructDiagnostic('StatusPage', new Error(deprecationHint)))
  }

  synthesize () {
    return null
  }
}

/**
 * Creates a Status Page.
 *
 * We strongly recommend upgrading to {@link StatusPageV3}.
 *
 * The original Status Page works with cards and services and per-check
 * incident automations. The new, v3 Status Page works with components, a simpler
 * impact based system and automations directly controllable from a status page.
 *
 * @deprecated Use {@link StatusPageV3} instead.
 */
export class StatusPage extends Construct {
  name: string
  cards: StatusPageCardProps[]
  url: string
  customDomain?: string
  logo?: string
  logoDark?: string
  redirectTo?: string
  favicon?: string
  defaultTheme?: StatusPageTheme

  static readonly __checklyType = 'status-page'

  /**
   * Constructs the Status Page instance
   *
   * @param logicalId unique project-scoped resource name identification
   * @param props status page configuration properties
   *
   * {@link https://www.checklyhq.com/docs/constructs/status-page/ Read more in the docs}
   */
  constructor (logicalId: string, props: StatusPageProps) {
    super(StatusPage.__checklyType, logicalId)
    this.recordProps(props)
    this.name = props.name
    this.url = props.url
    this.cards = props.cards
    this.customDomain = props.customDomain
    this.logo = props.logo
    this.logoDark = props.logoDark
    this.redirectTo = props.redirectTo
    this.favicon = props.favicon
    this.defaultTheme = props.defaultTheme

    Session.registerConstruct(this)
  }

  describe (): string {
    return `StatusPage:${this.logicalId}`
  }

  // eslint-disable-next-line require-await
  protected async onBeforeValidate (diagnostics: Diagnostics): Promise<void> {
    diagnostics.add(new DeprecatedConstructDiagnostic('StatusPage', new Error(deprecationHint)))
  }

  async validate (diagnostics: Diagnostics): Promise<void> {
    await super.validate(diagnostics)
    await this.onBeforeValidate(diagnostics)

    if (!Array.isArray(this.cards)) {
      diagnostics.add(new InvalidPropertyValueDiagnostic('cards', new Error('Value must be an array.')))
      return
    }
    for (const [index, card] of this.cards.entries()) {
      if (!card) {
        diagnostics.add(new InvalidPropertyValueDiagnostic(
          `cards[${index}]`,
          new Error(`Value must be a card, got ${String(card)}.`),
        ))
        continue
      }
      validateStatusPageServices(diagnostics, `cards[${index}].services`, card.services)
    }
  }

  /**
   * @param id - The UUID of the existing v2 status page
   *
   * @deprecated Use {@link StatusPageV3.fromId()} for a v3 status page.
   */
  static fromId (id: string) {
    return new StatusPageRef(`status-page-${id}`, id)
  }

  synthesize (): any | null {
    return {
      name: this.name,
      url: this.url,
      customDomain: this.customDomain,
      logo: this.logo,
      logoDark: this.logoDark,
      redirectTo: this.redirectTo,
      favicon: this.favicon,
      defaultTheme: this.defaultTheme,
      cards: this.cards.map(card => ({
        name: card.name,
        // A falsy value, such as `condition && [service]` leaves, is no list.
        services: (card.services || undefined)
          ?.map(service => Ref.from(service.logicalId)),
      })),
    }
  }
}
