const { EmailAlertChannel } = require('checkly/constructs')

// A .cts file is CommonJS source like a .cjs file: its `exports.default` is
// not listed.
Object.defineProperty(exports, '__esModule', { value: true })
exports.default = new EmailAlertChannel('typed', {
  address: 'typed@example.com',
})
