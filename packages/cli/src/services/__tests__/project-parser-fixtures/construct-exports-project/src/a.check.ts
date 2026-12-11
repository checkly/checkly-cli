import { ApiCheck } from 'checkly/constructs'

import { group, ops } from './shared/index.js'
import { storefront } from './lib/groups.js'
import { sms } from './native/sms.mjs'
import { chat } from './native/chat.js'
import { webhook } from './native/webhook.cjs'
import whole from './native/whole.cjs'
import transpiled from './native/transpiled.cjs'
// Loaded for its construct only; jiti's default import of it binds no construct.
import './native/hidden.cjs'
import typed from './native/typed.cts'
import esmDefault from './plain/esm.js'
import tsDefault from './shared/default-alert.js'

// Re-exported by the check file too, the farthest from its declaration.
export { ops as checkOps }

new ApiCheck('a', {
  name: 'A',
  group,
  alertChannels: [ops, sms, chat, webhook, whole, transpiled, typed, esmDefault, tsDefault],
  request: {
    method: 'GET',
    url: 'https://api.example.com/a',
  },
})

new ApiCheck('storefront-check', {
  name: 'Storefront',
  group: storefront,
  request: {
    method: 'GET',
    url: 'https://api.example.com/storefront',
  },
})
