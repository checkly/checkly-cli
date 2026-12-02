import { RootlyAlertChannel } from 'checkly/constructs'

// The secret comes from an environment variable that is not set.
export const productionOnCallRootlyAlert = new RootlyAlertChannel('production-on-call-rootly', {
  name: 'Production on-call',
  url: 'https://webhooks.rootly.com/webhooks/incoming/checkly_webhooks/notify/Service/abc',
  secret: process.env.CHECKLY_TEST_UNSET_ROOTLY_SECRET,
})
