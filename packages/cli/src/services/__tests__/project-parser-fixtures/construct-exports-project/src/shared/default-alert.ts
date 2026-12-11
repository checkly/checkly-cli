import { EmailAlertChannel } from 'checkly/constructs'

// Exported by default only, as `checkly import plan` imports it.
export default new EmailAlertChannel('ts-default', {
  address: 'ts-default@example.com',
})
