import { EmailAlertChannel } from 'checkly/constructs'

// A .cts file is CommonJS like a .cjs file: TypeScript compiles its
// `export default` to `exports.default`, which is not listed.
export default new EmailAlertChannel('typed', {
  address: 'typed@example.com',
})
