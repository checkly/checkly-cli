/* eslint-disable no-new */
import { ApiCheck, PrivateLocation } from 'checkly/constructs'

const privateLocation = new PrivateLocation('own-location', {
  name: 'Own location',
  slugName: 'own-location',
})

// One location by instance and one by slug name: their assignments are
// created in different places.
const privateLocations = [privateLocation, 'external-location']

new ApiCheck('deployed-check', {
  name: 'Deployed check',
  privateLocations,
  request: { method: 'GET', url: 'https://example.com' },
})

new ApiCheck('test-only-check', {
  name: 'Test-only check',
  testOnly: true,
  privateLocations: [...privateLocations, 'test-only-location'],
  request: { method: 'GET', url: 'https://example.com' },
})
