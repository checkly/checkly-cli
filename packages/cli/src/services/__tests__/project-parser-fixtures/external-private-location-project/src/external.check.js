/* eslint-disable no-new */
import { ApiCheck, CheckGroupV2, PrivateLocation } from 'checkly/constructs'

// The same private location of the account, outside the project, referred to
// by slug name and by ID: both must yield the same assignment logical IDs.
const EXTERNAL_ID = '6a1fbd84-7d43-4c0e-9d1e-0b6f6c0b2a11'

new CheckGroupV2('slug-group', {
  name: 'Slug group',
  privateLocations: ['external-location'],
})

new ApiCheck('slug-check', {
  name: 'Slug check',
  privateLocations: ['external-location'],
  request: { method: 'GET', url: 'https://example.com' },
})

new ApiCheck('from-id-check', {
  name: 'From ID check',
  privateLocations: [PrivateLocation.fromId(EXTERNAL_ID)],
  request: { method: 'GET', url: 'https://example.com' },
})
