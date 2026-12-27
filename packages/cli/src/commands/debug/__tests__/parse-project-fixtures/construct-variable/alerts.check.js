import { EmailAlertChannel } from 'checkly/constructs'

export const opsAlerts = new EmailAlertChannel('ops', { address: 'ops@example.com' })
