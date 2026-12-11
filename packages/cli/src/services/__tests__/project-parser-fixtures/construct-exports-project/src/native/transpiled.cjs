const { EmailAlertChannel } = require('checkly/constructs')

// CommonJS source setting `exports.default`, as a compiler does. jiti's
// default import binds `exports.default`, but a native ES-module importer
// (Node's own loader) gets the whole exports object, so `default` is not
// listed: an import generated for it would not work under either loader.
Object.defineProperty(exports, '__esModule', { value: true })
exports.default = new EmailAlertChannel('transpiled', {
  address: 'transpiled@example.com',
})
