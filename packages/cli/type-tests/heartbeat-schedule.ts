import type { HeartbeatMonitorProps } from '../src/constructs/index.js'

export const period: HeartbeatMonitorProps = {
  name: 'Nightly backup',
  period: 1,
  periodUnit: 'days',
  grace: 1,
  graceUnit: 'hours',
}

export const cron: HeartbeatMonitorProps = {
  name: 'Weekday report',
  expression: '0 15 * * 1-5',
  timezone: 'Europe/Berlin',
  grace: 30,
  graceUnit: 'minutes',
}

export const cronInUtc: HeartbeatMonitorProps = {
  name: 'Every quarter hour',
  expression: '*/15 * * * *',
  grace: 5,
  graceUnit: 'minutes',
}

// A heartbeat takes either a period or a cron expression: both, neither, or
// a timezone without an expression fail to compile.
// @ts-expect-error a period next to an expression
export const both: HeartbeatMonitorProps = {
  name: 'Both',
  period: 1,
  periodUnit: 'days',
  expression: '0 15 * * 1-5',
  grace: 1,
  graceUnit: 'hours',
}

// @ts-expect-error neither a period nor an expression
export const neither: HeartbeatMonitorProps = {
  name: 'Neither',
  grace: 1,
  graceUnit: 'hours',
}

// @ts-expect-error a timezone without an expression
export const timezoneWithPeriod: HeartbeatMonitorProps = {
  name: 'Timezone with a period',
  period: 1,
  periodUnit: 'days',
  timezone: 'Europe/Berlin',
  grace: 1,
  graceUnit: 'hours',
}
