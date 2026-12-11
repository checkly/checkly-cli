const { ApiCheck } = require('checkly/constructs')

const { voice } = require('./voice.cjs')

new ApiCheck('v', {
  name: 'V',
  alertChannels: [voice],
  request: {
    method: 'GET',
    url: 'https://api.example.com/v',
  },
})
