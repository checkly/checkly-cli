const { EmailAlertChannel } = require('checkly/constructs')

// A CommonJS module a .cjs check file requires: Node's own loader evaluates it.
exports.voice = new EmailAlertChannel('voice', {
  address: 'voice@example.com',
})
