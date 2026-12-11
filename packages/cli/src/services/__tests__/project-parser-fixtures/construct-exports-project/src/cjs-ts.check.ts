// A TypeScript check file whose exports are the construct itself.
import { EmailAlertChannel } from 'checkly/constructs'

module.exports = new EmailAlertChannel('cjs-ts', {
  address: 'cjs-ts@example.com',
})
