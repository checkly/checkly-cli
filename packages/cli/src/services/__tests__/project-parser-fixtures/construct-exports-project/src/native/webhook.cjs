const { EmailAlertChannel } = require('checkly/constructs')

// A CommonJS module imported by a TypeScript check file: jiti keeps it in
// require.cache.
exports.webhook = new EmailAlertChannel('webhook', {
  address: 'webhook@example.com',
})
