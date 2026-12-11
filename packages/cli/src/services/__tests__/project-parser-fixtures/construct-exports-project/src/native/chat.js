import { EmailAlertChannel } from 'checkly/constructs'

// A .js module in a "type": "module" package, imported by a TypeScript check
// file: jiti leaves it to Node's ESM loader.
export const chat = new EmailAlertChannel('chat', {
  address: 'chat@example.com',
})
