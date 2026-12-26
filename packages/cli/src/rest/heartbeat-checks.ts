import type { AxiosResponse } from 'axios'

import { RestResource } from './rest-resource.js'

export interface HeartbeatCheck {
  pingUrl: string
  name: string
}

interface HeartbeatCheckResponse {
  heartbeat?: { pingUrl?: string }
  name: string
}

class HeartbeatChecks extends RestResource {
  // Picked from the response here rather than in a `transformResponse`: axios
  // runs that on error answers too, which have no heartbeat, so it would throw
  // an error of its own in place of the API's.
  async get (id: string): Promise<AxiosResponse<HeartbeatCheck>> {
    const response = await this.api.get<HeartbeatCheckResponse>(`/v1/checks/${id}`)
    const { heartbeat, name } = response.data ?? {}
    const pingUrl = heartbeat?.pingUrl
    if (!pingUrl) {
      throw new Error('The Checkly API answered without a ping URL.')
    }
    return { ...response, data: { pingUrl, name } }
  }
}

export default HeartbeatChecks
