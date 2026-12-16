# Heartbeat Monitor

- Import the `HeartbeatMonitor` construct from `checkly/constructs`.
- Set either `period` and `periodUnit` (a ping every period), or a five-field cron `expression` with an optional IANA `timezone` (a ping each time the expression matches, `UTC` by default), never both. With an `expression`, `grace` must be greater than 0, and the day of month or the day of week must be `*`, for example `expression: '0 15 * * 1-5', timezone: 'Europe/Berlin'`.

<!-- EXAMPLE: HEARTBEAT_MONITOR -->
