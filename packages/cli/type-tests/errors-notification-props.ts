import type { EmailAlertChannelProps, PhoneCallAlertChannelProps, SmsAlertChannelProps } from '../src/constructs/index.js'

/**
 * SMS and phone call channels never receive Errors notifications, so their
 * props reject the Errors notification flags.
 */

export const sms: SmsAlertChannelProps = {
  phoneNumber: '+1',
  // @ts-expect-error SMS channels have no Errors notification props.
  sendErrorCreated: true,
}

export const call: PhoneCallAlertChannelProps = {
  phoneNumber: '+1',
  // @ts-expect-error Phone call channels have no Errors notification props.
  sendErrorGroupResolved: true,
}

export const smsFirstName: SmsAlertChannelProps = {
  phoneNumber: '+1',
  // @ts-expect-error SMS channels have no Errors notification props, under their first names either.
  sendErrorGroupCreated: true,
}

// The first names still type-check next to the new ones.
export const email: EmailAlertChannelProps = {
  address: 'ops@example.test',
  sendErrorCreated: true,
  sendErrorRegression: false,
  sendErrorResolved: true,
  sendErrorGroupCreated: true,
  sendErrorGroupRegression: false,
  sendErrorGroupResolved: true,
}
