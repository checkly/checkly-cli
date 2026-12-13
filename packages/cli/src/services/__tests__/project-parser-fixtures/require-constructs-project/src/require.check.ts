// The only access to the constructs in this project is a require in a file
// jiti compiles: nothing has loaded them through Node's own require first.
const { ApiCheck, EmailAlertChannel } = require('checkly/constructs')

export const alert = new EmailAlertChannel('required-alert', {
  address: 'required@example.com',
})

new ApiCheck('required-check', {
  name: 'Required',
  alertChannels: [alert],
  request: {
    method: 'GET',
    url: 'https://api.example.com/required',
  },
})
