import type { MaintenanceWindowReminder } from '../maintenance-window.js'

const UNIT_MINUTES = { days: 1440, hours: 60, minutes: 1 } as const

/** The keys a reminder may hold. */
export const REMINDER_UNITS = Object.keys(UNIT_MINUTES)

/** The total minutes of a reminder, as the API takes it. */
export function reminderMinutes (reminder: MaintenanceWindowReminder): number {
  return (reminder.days ?? 0) * UNIT_MINUTES.days + (reminder.hours ?? 0) * UNIT_MINUTES.hours
    + (reminder.minutes ?? 0)
}

/** A reminder of `minutes` in the largest unit that holds it whole: 1440 is `{ days: 1 }`, 90 `{ minutes: 90 }`. */
export function reminderFromMinutes (minutes: number): MaintenanceWindowReminder {
  if (minutes % UNIT_MINUTES.days === 0) {
    return { days: minutes / UNIT_MINUTES.days }
  }
  if (minutes % UNIT_MINUTES.hours === 0) {
    return { hours: minutes / UNIT_MINUTES.hours }
  }
  return { minutes }
}
