import type {
  ApiCheckProps,
  IncidentTrigger,
  StatusPageCardProps,
  StatusPageService,
  UrlMonitorProps,
} from '../src/constructs/index.js'

// A status page service referenced by ID, as `checkly import` writes one the
// project does not declare, is accepted wherever a service is: as an incident
// trigger's service on checks and monitors, and among a card's services.
declare const referenced: ReturnType<typeof StatusPageService.fromId>
declare const declared: StatusPageService

export const triggers: IncidentTrigger[] = [
  { service: referenced, severity: 'MAJOR', name: 'Down', description: 'It is down', notifySubscribers: true },
  { service: declared, severity: 'MINOR', name: 'Slow', description: 'It is slow', notifySubscribers: false },
]

export const checkTrigger: ApiCheckProps['triggerIncident'] = triggers[0]

export const monitorTrigger: UrlMonitorProps['triggerIncident'] = triggers[0]

export const card: StatusPageCardProps = { name: 'Card', services: [referenced, declared] }
