const { EmailAlertChannel } = require('checkly/constructs')

// CommonJS source with a non-enumerable `default`, looked for among the
// exports of its declaring module: not listed, and no reason for loading the
// check file to fail.
Object.defineProperty(exports, 'default', {
  value: new EmailAlertChannel('hidden', {
    address: 'hidden@example.com',
  }),
})
