# Supporting Constructs

## Status Page

- Import `StatusPageV3`, `StatusPageV3Component` and `StatusPageV3AutomationRule` from `checkly/constructs`.
- A v3 status page has no cards or services. Its structure is declared with `StatusPageV3Component` constructs that point at the page via `statusPage`; nest a `SERVICE` under a `GROUP` via `parent`.
- `StatusPageV3AutomationRule` opens one incident impacting the listed components when a check whose tags overlap with the rule's `tags` fails, and resolves it on recovery. Requires the automated incident management add-on.
- A logical id deployed as a `StatusPage` cannot be redeployed as a `StatusPageV3` (or vice versa); use a new logical id.
- `themeColors` overrides the page's colors per theme (`light` and `dark`) with hex strings; only the colors you set change, the rest keep the defaults. Requires custom theme colors on the plan.
- Type-specific settings are top-level props checked against `type`: both types take `showHistoricalData` (default `true`); only a `GROUP` takes `expandedByDefault` (default `false`). Omit them to keep the defaults.

```ts
import { StatusPageV3, StatusPageV3AutomationRule, StatusPageV3Component } from 'checkly/constructs'

const statusPage = new StatusPageV3('example-status-page-v3', {
  name: 'Example Status Page',
  url: 'example-status-page-v3',
  customDomain: 'status.example.com',
  defaultTheme: 'AUTO',
  themeColors: {
    light: { linkFontColor: '#005AC2', primaryButtonBackgroundColor: '#151A1E' },
    dark: { linkFontColor: '#248AFF' },
  },
})

const webApp = new StatusPageV3Component('example-web-app-group', {
  statusPage,
  type: 'GROUP',
  name: 'Web application',
  displayOrder: 1,
  expandedByDefault: true,
})

const signUp = new StatusPageV3Component('example-sign-up-service', {
  statusPage,
  parent: webApp,
  type: 'SERVICE',
  name: 'Sign up',
  description: 'The sign up flow',
  displayOrder: 1,
  showHistoricalData: false,
})

new StatusPageV3AutomationRule('example-api-down-rule', {
  statusPage,
  name: 'API down',
  firstUpdate: 'The API is down, we are investigating.',
  lastUpdate: 'The API has recovered.',
  tags: ['api:public'],
  coolDownMinutes: 5,
  components: [{ component: signUp, targetImpact: 'MAJOR_OUTAGE' }],
})
```

`StatusPage` and `StatusPageService` are the deprecated v2 status page constructs; use them only to maintain an existing v2 page.

## Dashboard

- Import the `Dashboard` construct from `checkly/constructs`.
- Dashboards are used to display the results of your checks on screens external to Checkly.
- To apply custom styling, set `customCSS` to an entrypoint object so Checkly bundles and hosts the file: `customCSS: { entrypoint: './dashboard.css' }`. Passing a raw string read with `fs.readFileSync` is rejected at deploy time.

<!-- EXAMPLE: DASHBOARD -->

## Maintenance Window

- Import the `MaintenanceWindow` construct from `checkly/constructs`.
- Maintenance windows pause checks (`tags` or `pauseAllChecks`) and/or silence their alerts while the checks keep running (`silenceAlertsTags` or `silenceAllAlerts`).
- Set `timezone` (an IANA name such as `America/New_York`) so recurring windows keep their local time.
- A window repeats by `repeatInterval` and `repeatUnit`, or by `repeatCron`, never both. `repeatCron` is a five-field cron expression read in `timezone`, with a single number for the minute and for the hour, such as `'0 22 * * 6'` for every Saturday at 22:00. `startsAt` must be an occurrence of the expression.
- `statusPageVisibility` shows the window on status pages: `enabled`, `severity`, subscriber notifications, the linked `statusPages` (v3 pages, or a deprecated v2 `StatusPage`, which shows services only), affected `services`, and per v3 page `componentConfigs` (`{ statusPage, components: [{ component, status }] }` or `affectAllComponents: true`). Leaving it out hides the window from status pages and unlinks it on deploy.

<!-- EXAMPLE: MAINTENANCE_WINDOW -->

## Private Location

- Import the `PrivateLocation` construct from `checkly/constructs`.
- Private locations are used to run checks from your own infrastructure with the Checkly Agent, an OCI compatible container.

<!-- EXAMPLE: PRIVATE_LOCATION -->
