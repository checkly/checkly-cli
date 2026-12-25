// The tsconfig's `baseUrl` turns this into the path of a file.
const { ApiCheck } = require('checkly/constructs')

new ApiCheck('tsconfig-check', {
  name: 'Through the tsconfig',
  request: {
    method: 'GET',
    url: 'https://api.example.com/tsconfig',
  },
})
