/* eslint-disable no-new */
import { BrowserCheck } from 'checkly/constructs'

for (const runtimeId of ['2022.10', '2024.02', '2024.09', '2025.04', '2026.04', '2027.01']) {
  new BrowserCheck(`probe-${runtimeId}`, {
    name: `probe ${runtimeId}`,
    runtimeId,
    code: { entrypoint: './probe.spec.js' },
  })
}
