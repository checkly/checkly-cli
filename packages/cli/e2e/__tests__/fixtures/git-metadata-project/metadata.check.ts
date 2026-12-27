/* eslint-disable no-new */
import { ApiCheck } from 'checkly/constructs'

new ApiCheck('git-metadata-check', {
  name: 'Git Metadata Check',
  activated: false,
  locations: ['eu-central-1'],
  tags: [process.env.EXECUTION_ID!],
  request: {
    url: 'https://www.google.com',
    method: 'GET',
    followRedirects: false,
    skipSSL: false,
    assertions: [],
  },
})
