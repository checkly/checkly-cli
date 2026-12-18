/* eslint-disable */
import { ApiCheck, CheckGroupV2 } from 'checkly/constructs'

const request = {
  url: 'https://www.google.com',
  method: 'GET' as const,
  assertions: [],
}

new ApiCheck('activated-check', {
  name: 'Activated Check',
  request,
})

new ApiCheck('deactivated-check', {
  name: 'Deactivated Check',
  activated: false,
  request,
})

const deactivatedGroup = new CheckGroupV2('deactivated-group', {
  name: 'Deactivated Group',
  activated: false,
})

new ApiCheck('check-in-deactivated-group', {
  name: 'Check In Deactivated Group',
  group: deactivatedGroup,
  request,
})
