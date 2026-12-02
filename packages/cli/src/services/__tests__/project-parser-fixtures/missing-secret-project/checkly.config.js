import { defineConfig } from 'checkly'
import { IncidentioAlertChannel } from 'checkly/constructs'

// Constructed while the config loads, before the project is parsed. The API
// key comes from an environment variable that is not set.
export const incidentIoAlert = new IncidentioAlertChannel('incident-io', {
  name: 'incident.io',
  url: 'https://api.incident.io/v2/alert_events/http/abc',
  apiKey: process.env.CHECKLY_TEST_UNSET_INCIDENTIO_API_KEY,
})

const config = defineConfig({
  projectName: 'missing secret project',
  logicalId: 'missing-secret-project-id',
  repoUrl: 'https://github.com/checkly/checkly-cli',
})

export default config
