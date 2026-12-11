import { EmailAlertChannel } from 'checkly/constructs'

// An ES module .js file in a package without "type": "module", imported by
// a TypeScript check file: jiti compiles it into require.cache.
export default new EmailAlertChannel('esm-default', {
  address: 'esm-default@example.com',
})
