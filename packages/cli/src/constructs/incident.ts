import { StatusPageService, StatusPageServiceRef } from './status-page-service.js'
import {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  type StatusPageV3AutomationRule, // Used for @links in comments.
} from './status-page-v3-automation-rule.js'

type IncidentSeverity = 'MINOR' | 'MEDIUM' | 'MAJOR' | 'CRITICAL'

/**
 * Creates and resolves an incident on a v2 status page service based on a
 * check's alert configuration.
 *
 * v3 status pages automate incidents with automation rules instead, which
 * match failing checks by their tags.
 *
 * @deprecated Use a {@link StatusPageV3AutomationRule} on a v3 status page instead.
 */
export interface IncidentTrigger {
  /**
   * The status page service that this incident will be associated with: one
   * the project declares, or an existing one referenced with
   * {@link StatusPageService.fromId()}.
   */
  service: StatusPageService | StatusPageServiceRef
  /** The severity level of the incident. */
  severity: IncidentSeverity
  /** The name of the incident. */
  name: string
  /** A detailed description of the incident. */
  description: string
  /** Whether to notify subscribers when the incident is triggered. */
  notifySubscribers: boolean
}
