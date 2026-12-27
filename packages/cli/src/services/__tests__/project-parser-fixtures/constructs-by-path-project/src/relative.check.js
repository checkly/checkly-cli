const { ApiCheck } = require('../node_modules/checkly/constructs')

new ApiCheck('relative-check', {
  name: 'Through a relative path',
  request: {
    method: 'GET',
    url: 'https://api.example.com/relative',
  },
})
