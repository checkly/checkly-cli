import { EmailAlertChannel } from 'checkly/constructs'

// Imported by a TypeScript check file, so jiti evaluates it.

export const sms = new EmailAlertChannel('sms', {
  address: 'sms@example.com',
})
