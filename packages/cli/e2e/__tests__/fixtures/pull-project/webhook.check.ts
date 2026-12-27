import { WebhookAlertChannel } from 'checkly/constructs'

// No check subscribes to it, so it never sends anything.
new WebhookAlertChannel('webhook', {
  name: `Pull webhook ${process.env.PROJECT_LOGICAL_ID}`,
  url: 'https://example.com/hook',
  template: '{"check":"{{CHECK_NAME}}"}',
})
