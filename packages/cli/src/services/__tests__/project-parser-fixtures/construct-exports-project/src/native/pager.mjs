import { EmailAlertChannel } from 'checkly/constructs'

// Imported by a .mjs check file, so Node's own loader evaluates it.
export const pager = new EmailAlertChannel('pager', {
  address: 'pager@example.com',
})
