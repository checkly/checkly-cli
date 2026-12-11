import { ApiCheck } from 'checkly/constructs'

import { pager } from './pager.mjs'

new ApiCheck('n', {
  name: 'N',
  alertChannels: [pager],
  request: {
    method: 'GET',
    url: 'https://api.example.com/n',
  },
})
