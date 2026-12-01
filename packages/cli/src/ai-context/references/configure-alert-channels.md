# Alert Channels

- Alert channels are used to send notifications when checks and monitors fail or recover.
- Alert channels are added to checks, monitors, and check groups constructs by adding them to the `alertChannels` array property.

Here are some examples of how to create different types of alert channels.

All available alerts are described in the [Checkly docs](https://www.checklyhq.com/docs/constructs/overview/).

*Important*: Don't make up email addresses, phone numbers, Slack channel names or similar static values. Scan the project to discover a valid configuration or ask what the values should be.

For new Slack notifications, prefer `SlackAppAlertChannel`. It uses the Checkly Slack App and only needs Slack `#channel` names, channel IDs (such as `C0123456789`) or `@user` handles in `slackChannels`. It needs the Checkly Slack App connected to the Checkly account: without it, `npx checkly validate`, `test` and `deploy` fail with "Checkly Slack app not connected". If you can't confirm the app is connected, ask before adding one.

Some alert channels need an integration that not every Checkly plan includes, such as PagerDuty, Opsgenie, SMS, phone calls or some webhook integrations. For a channel whose integration the account's plan doesn't include, `npx checkly validate`, `test` and `deploy` fail with "Integration not included in your plan". If that happens, ask whether to upgrade the plan or remove the channel instead of working around it.

## Email Alert Channel

<!-- EXAMPLE: EMAIL_ALERT_CHANNEL -->

## Phone Call Alert Channel

<!-- EXAMPLE: PHONE_CALL_ALERT_CHANNEL -->

## Slack App Alert Channel

<!-- EXAMPLE: SLACK_APP_ALERT_CHANNEL -->

## Telegram Alert Channel

Sends alerts to a Telegram chat via a bot. Use the optional `messageThreadId` property to post into a specific forum topic within a Telegram group.

<!-- EXAMPLE: TELEGRAM_ALERT_CHANNEL -->

## Incident.io Alert Channel

Sends alerts to Incident.io via the webhook URL and API key created when installing the Checkly integration.

<!-- EXAMPLE: INCIDENTIO_ALERT_CHANNEL -->

## Rootly Alert Channel

Sends alerts to a Rootly service, team or escalation policy via the Rootly webhook URL and the secret of the Checkly alert source in Rootly.

<!-- EXAMPLE: ROOTLY_ALERT_CHANNEL -->

## Microsoft Teams Alert Channel

Sends alerts to a Microsoft Teams channel via an incoming webhook URL.

<!-- EXAMPLE: MSTEAMS_ALERT_CHANNEL -->
