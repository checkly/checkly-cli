import { CheckGroupV2 } from 'checkly/constructs'

// Creates a group on behalf of its caller, which exports it.
export function makeGroup (logicalId: string) {
  return new CheckGroupV2(logicalId, { name: logicalId })
}
