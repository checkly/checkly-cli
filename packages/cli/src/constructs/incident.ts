import { StatusPageService, StatusPageServiceRef } from './status-page-service.js'

type IncidentSeverity = 'MINOR' | 'MEDIUM' | 'MAJOR' | 'CRITICAL'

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
