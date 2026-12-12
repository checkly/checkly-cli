import type { PhoneCallAlertChannelProps, SmsAlertChannelProps } from '../src/constructs/index.js'

/**
 * SMS and phone call channels never receive Errors notifications, so their
 * props reject the Errors notification flags.
 */

export const sms: SmsAlertChannelProps = {
  phoneNumber: '+1',
  // @ts-expect-error SMS channels have no Errors notification props.
  sendErrorGroupCreated: true,
}

export const call: PhoneCallAlertChannelProps = {
  phoneNumber: '+1',
  // @ts-expect-error Phone call channels have no Errors notification props.
  sendErrorGroupResolved: true,
}
