const { EmailAlertChannel } = require('checkly/constructs')

// A CommonJS module whose exports are the construct itself, imported by a
// TypeScript check file: jiti keeps it in require.cache. A construct held
// by one of its properties is no export of the module.
const whole = new EmailAlertChannel('whole', {
  address: 'whole@example.com',
})
whole.extra = new EmailAlertChannel('whole-extra', {
  address: 'whole-extra@example.com',
})

module.exports = whole
