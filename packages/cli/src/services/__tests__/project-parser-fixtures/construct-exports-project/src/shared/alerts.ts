import { CheckGroupV2, EmailAlertChannel } from 'checkly/constructs'

// Not matched by the check glob; only reached through the barrel.
export const ops = new EmailAlertChannel('ops', {
  address: 'ops@example.com',
})

export const group = new CheckGroupV2('shared-group', {
  name: 'Shared group',
})
