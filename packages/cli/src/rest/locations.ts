import { RestResource } from './rest-resource.js'

export interface Location {
  name: string
  region: string
}

class Locations extends RestResource {
  getAll (options: { signal?: AbortSignal } = {}) {
    return this.api.get<Array<Location>>('/v1/locations', { signal: options.signal })
  }
}

export default Locations
