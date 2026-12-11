// A TypeScript check file whose exports are the construct itself.
const { EmailAlertChannel } = require('checkly/constructs')

module.exports = new EmailAlertChannel('cjs-ts', {
  address: 'cjs-ts@example.com',
})
