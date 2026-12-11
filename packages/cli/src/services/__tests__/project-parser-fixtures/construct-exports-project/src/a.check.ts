import { ApiCheck } from 'checkly/constructs'

import { group, ops } from './shared/index.js'
import { storefront } from './lib/groups.js'
import { sms } from './native/sms.mjs'
import { chat } from './native/chat.js'
import { webhook } from './native/webhook.cjs'

// Re-exported by the check file too, the farthest from its declaration.
export { ops as checkOps }

new ApiCheck('a', {
  name: 'A',
  group,
  alertChannels: [ops, sms, chat, webhook],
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
