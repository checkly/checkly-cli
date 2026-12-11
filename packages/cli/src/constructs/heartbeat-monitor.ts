import { Monitor, MonitorProps } from './monitor.js'
import { Session } from './session.js'
import { DateTime } from 'luxon'
import { CheckTypes } from '../constants.js'

type TimeUnits = 'seconds' | 'minutes' | 'hours' | 'days'

export interface Heartbeat {
  /**
   * The expected period of time between each ping. Between 30 seconds and 365 days.
   */
  period: number
  /**
   * The unit of time for the period.
   */
  periodUnit: TimeUnits
  /**
   * The grace period to wait for before sending an alert. Between 0 seconds and 365 days.
   */
  grace: number
  /*
    * The unit of time for the grace period.
   */
  graceUnit: TimeUnits
}

export interface HeartbeatMonitorProps extends MonitorProps {
  period: number
  periodUnit: TimeUnits
  grace: number
  graceUnit: TimeUnits
}

function _customPeriodGraceValidation (heartbeat: Heartbeat) {
  const now = DateTime.now()
  const addedTimePeriod = now.plus({ [heartbeat.periodUnit]: heartbeat.period })
  const addedGracePeriod = now.plus({ [heartbeat.graceUnit]: heartbeat.grace })

  const MAX_PERIOD_GRACE_DAYS = 365
  const MIN_PERIOD_SECONDS = 30

  if (
    addedTimePeriod.diff(now, 'days').days > MAX_PERIOD_GRACE_DAYS
    || addedTimePeriod.diff(now, 'seconds').seconds < MIN_PERIOD_SECONDS
  ) {
    throw new Error('Period must be between 30 seconds and 365 days.')
  }

  if (addedGracePeriod.diff(now, 'days').days > MAX_PERIOD_GRACE_DAYS) {
    throw new Error('Grace must be less than 366 days.')
  }
}

/**
 * Creates a Heartbeat Monitor
 */
export class HeartbeatMonitor extends Monitor {
  static readonly __checkType = CheckTypes.HEARTBEAT

  heartbeat: Heartbeat

  /**
   * Constructs the Heartbeat Monitor instance
   *
   * @param logicalId unique project-scoped resource name identification
   * @param props configuration properties
   * {@link https://www.checklyhq.com/docs/constructs/heartbeat-monitor/ Read more in the docs}
   */
  constructor (logicalId: string, props: HeartbeatMonitorProps) {
    super(logicalId, props)

    _customPeriodGraceValidation(props)
    this.heartbeat = {
      period: props.period,
      periodUnit: props.periodUnit,
      grace: props.grace,
      graceUnit: props.graceUnit,
    }

    Session.registerConstruct(this)
    this.addSubscriptions()
  }

  // Heartbeat monitors wait for pings instead of running anywhere.
  protected validateRunLocations (): void {}

  describe (): string {
    return `HeartbeatMonitor:${this.logicalId}`
  }

  synthesize (): any | null {
    return {
      ...super.synthesize(),
      checkType: HeartbeatMonitor.__checkType,
      heartbeat: this.heartbeat,
    }
  }
}
